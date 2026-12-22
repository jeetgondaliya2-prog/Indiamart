import { defineChannel, GET, HEAD } from "eve/channels";
import { localDev, routeAuth, vercelOidc } from "eve/channels/auth";
import {
  activeTurn,
  calls,
  deliveries,
  emptySessionView,
  failure,
  foldEvents,
  idle,
  interactions,
  openInteractions,
  parts,
  turns,
  usage,
  type ReceivedEvent,
} from "eve/events";

import appJs from "../../ui/app.js?raw";
import indexHtml from "../../ui/index.html?raw";
import stylesCss from "../../ui/styles.css?raw";
import tonightRaw from "../../scripts/tonight.json?raw";
import { AlertBatchSchema, nightKey } from "../lib/alert-feed.ts";
import { operatorToken } from "../lib/auth.ts";
import { allServiceSnapshots, listAlertHistory, recentChanges } from "../lib/lookups.ts";
import { toNightMinutes } from "../lib/ops-data.ts";

const authenticateUi = (request: Request) => routeAuth(request, [localDev(), vercelOidc(), operatorToken]);

function htmlResponse(body: string, method = "GET") {
  return new Response(method === "HEAD" ? null : body, {
    headers: {
      "cache-control": "no-store",
      "content-type": "text/html; charset=utf-8",
    },
  });
}

function assetResponse(body: string, contentType: string, method = "GET") {
  return new Response(method === "HEAD" ? null : body, {
    headers: {
      "cache-control": "no-store",
      "content-type": contentType,
    },
  });
}

function parseTonightAlerts() {
  try {
    const raw = JSON.parse(tonightRaw) as { alerts?: unknown };
    return AlertBatchSchema.parse({ alerts: raw.alerts }).alerts;
  } catch {
    return [];
  }
}

const AUDITED_TOOLS = new Set(["update_incident_board", "request_action", "no_reply"]);

export default defineChannel({
  routes: [
    GET("/", async () => htmlResponse(indexHtml, "GET")),
    HEAD("/", async () => htmlResponse(indexHtml, "HEAD")),

    GET("/eve/v1/ui/styles.css", async () => assetResponse(stylesCss, "text/css; charset=utf-8", "GET")),
    HEAD("/eve/v1/ui/styles.css", async () => assetResponse(stylesCss, "text/css; charset=utf-8", "HEAD")),

    GET("/eve/v1/ui/app.js", async () => assetResponse(appJs, "application/javascript; charset=utf-8", "GET")),
    HEAD("/eve/v1/ui/app.js", async () => assetResponse(appJs, "application/javascript; charset=utf-8", "HEAD")),

    GET("/eve/v1/ui/ops", async (request, { describe, readSkill }) => {
      const auth = await authenticateUi(request);
      if (auth instanceof Response) return auth;

      const url = new URL(request.url);
      const at = url.searchParams.get("at")?.trim() || "03:18";
      const firstSymptomAt = url.searchParams.get("firstSymptomAt")?.trim() || "02:50";

      if (toNightMinutes(at) === null) {
        return Response.json({ ok: false, error: `Invalid time "${at}". Use HH:MM in IST.` }, { status: 400 });
      }
      if (toNightMinutes(firstSymptomAt) === null) {
        return Response.json({ ok: false, error: `Invalid firstSymptomAt "${firstSymptomAt}".` }, { status: 400 });
      }

      const agentDesc = await describe();
      const skills = await Promise.all(
        agentDesc.skills.map(async (skill) => {
          let content = "";
          try {
            content = new TextDecoder().decode(await readSkill(skill.name));
          } catch {}
          return { name: skill.name, description: skill.description, content };
        }),
      );

      return Response.json({
        ok: true,
        nightKey: nightKey(new Date()),
        at,
        firstSymptomAt,
        agent: {
          name: agentDesc.name,
          description: agentDesc.description,
          tools: agentDesc.tools.map((t) => ({ name: t.name, description: t.description })),
          skills,
        },
        environment: {
          isLocalDev: process.env.EVE_DEV === "1" || auth.authenticator === "local-dev",
          authMode: auth.authenticator,
          hasNotifyWebhook: Boolean(process.env.ONCALL_NOTIFY_URL?.trim()),
          hasAlertsSecret: Boolean(process.env.ALERTS_WEBHOOK_SECRET?.trim()),
          hasUiToken: Boolean(process.env.ONCALL_UI_TOKEN?.trim()),
        },
        tonightAlerts: parseTonightAlerts(),
        services: allServiceSnapshots(at),
        changes: recentChanges({ before: at, firstSymptomAt }),
        history: listAlertHistory(),
      });
    }),

    GET("/eve/v1/ui/session/:sessionId/summary", async (request, { attachSession, params }) => {
      const auth = await authenticateUi(request);
      if (auth instanceof Response) return auth;

      const sessionId = params.sessionId ?? "";
      if (!sessionId) {
        return Response.json({ ok: false, error: "Missing sessionId." }, { status: 400 });
      }

      const events: ReceivedEvent[] = [];
      try {
        for await (const event of attachSession(sessionId).stream({ follow: false, signal: request.signal })) {
          events.push(event as unknown as ReceivedEvent);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Could not read session stream.";
        return Response.json({ ok: false, error: message }, { status: 404 });
      }

      const view = emptySessionView();
      foldEvents(view, events);

      const allCalls = calls(view);
      const boardCalls = allCalls.filter((c) => c.name === "update_incident_board");
      const latestBoard = boardCalls.at(-1)?.input ?? null;
      const quietCalls = allCalls.filter((c) => c.name === "no_reply");
      const actionCalls = allCalls.filter((c) => c.name === "request_action");
      const allInteractions = interactions(view);

      const auditEntries = [
        ...allCalls
          .filter((c) => AUDITED_TOOLS.has(c.name) && (c.state === "completed" || c.state === "failed" || c.state === "rejected" || c.state === "cancelled"))
          .map((c) => ({
            kind: "call" as const,
            at: c.endedAt ?? c.startedAt ?? null,
            callId: c.callId,
            tool: c.name,
            outcome: c.outcome ?? c.state,
            input: c.input ?? null,
            output: c.output ?? null,
            reason: c.reason ?? null,
            error: c.error?.message ?? null,
          })),
        ...allInteractions
          .filter((item) => item.status === "settled")
          .map((item) => ({
            kind: "interaction" as const,
            at: null,
            interactionId: item.interactionId,
            tool: item.call?.name ?? "interaction",
            outcome: item.outcome ?? "settled",
            answer: item.answer ?? null,
            reason: item.reason ?? null,
          })),
      ];

      const lastLine = events.at(-1)?.meta.position.line;
      return Response.json({
        ok: true,
        sessionId,
        nextStreamIndex: lastLine === undefined ? 0 : lastLine + 1,
        idle: idle(view),
        activeTurn: activeTurn(view) ?? null,
        failure: failure(view) ?? null,
        usage: usage(view),
        board: latestBoard,
        boardHistoryCount: boardCalls.length,
        quietCalls,
        actionCalls,
        openApprovals: openInteractions(view),
        turns: turns(view),
        deliveries: deliveries(view),
        calls: allCalls,
        parts: parts(view),
        auditEntries,
      });
    }),
  ],
});
