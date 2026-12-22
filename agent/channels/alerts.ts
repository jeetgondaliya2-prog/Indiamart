// Alert webhook: pagers, Slack alert bots, partner mail and support DMs post here.
// Every alert for one on-call night lands in the same incident session, so the
// agent judges each new alert against everything it has already seen.
//
//   POST /eve/v1/alerts            body: { incidentKey?, alerts: [...] }   (?wait=1 returns the reply)
//   GET  /eve/v1/alerts/:incidentKey   -> { sessionId } so a person can join the conversation
//
// Auth: "Authorization: Bearer $ALERTS_WEBHOOK_SECRET", or localhost under `eve dev`.

import { timingSafeEqual } from "node:crypto";

import { defineChannel, GET, POST } from "eve/channels";
import { type AuthFn, extractBearerToken, localDev, routeAuth } from "eve/channels/auth";
import { isScheduleAuth } from "eve/schedules";

import { ALERT_FORWARDER, AlertBatchSchema, incidentAddress, markRepeats, nightKey, renderAlertFeed } from "../lib/alert-feed.ts";
import { operatorToken, sha256 } from "../lib/auth.ts";

interface AlertsState {
  incidentKey: string | null;
  /** Every alert id this incident has received (the newest 500). */
  alertIds: string[];
  /** The ids in the delivery being handled; deliver() moves them into alertIds. */
  incoming: string[] | null;
}

const MAX_BODY_BYTES = 256 * 1024;

const webhookSecret: AuthFn<Request> = (request) => {
  const expected = process.env.ALERTS_WEBHOOK_SECRET;
  const given = extractBearerToken(request.headers.get("authorization"));
  if (!expected || !given) return null;
  return timingSafeEqual(sha256(given), sha256(expected)) ? { ...ALERT_FORWARDER, attributes: {} } : null;
};

const authenticate = (request: Request) => routeAuth(request, [webhookSecret, localDev()]);
const authenticateRead = (request: Request) => routeAuth(request, [webhookSecret, localDev(), operatorToken]);

/** Reads the body, but stops once it passes `limit`, even when no Content-Length was sent. */
async function readBody(request: Request, limit: number): Promise<string | null> {
  if (Number(request.headers.get("content-length") ?? 0) > limit) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Posts one line to ONCALL_NOTIFY_URL (a Slack-style incoming webhook), when it is set. */
function notify(text: string): Promise<void> | undefined {
  const url = process.env.ONCALL_NOTIFY_URL;
  if (!url) return undefined;
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text }),
    signal: AbortSignal.timeout(10_000),
  })
    .then((response) => {
      if (!response.ok) console.warn(`[alerts] notify failed: HTTP ${response.status}`);
    })
    .catch((error: unknown) => console.warn("[alerts] notify failed:", error));
}

const initialState: AlertsState = { incidentKey: null, alertIds: [], incoming: null };

export default defineChannel({
  // Alerts wait for the current turn to finish; a burst of queued alerts from the
  // same forwarder is merged into one turn.
  turnPolicy: "queue",
  state: initialState,
  context(state) {
    return { state };
  },
  // An exact retry (the same set of ids) never gets here: its idempotency key is
  // already used. A batch that repeats ids alongside new ones is delivered with the
  // repeats marked, so the agent judges only what is new.
  deliver(payload, channel) {
    const next = payload.state;
    if (!next) return;
    const state = channel.state;
    state.incidentKey = next.incidentKey ?? state.incidentKey;
    const incoming = next.incoming ?? [];
    state.incoming = null;
    const seen = new Set(state.alertIds);
    for (const id of incoming) {
      if (!state.alertIds.includes(id)) state.alertIds.push(id);
    }
    if (state.alertIds.length > 500) state.alertIds.splice(0, state.alertIds.length - 500);
    if (typeof payload.message !== "string" || !incoming.some((id) => seen.has(id))) return;
    const { auth: _auth, state: _state, ...delivery } = payload;
    return { ...delivery, message: markRepeats(payload.message, incoming, seen) };
  },
  metadata(state) {
    return { incidentKey: state.incidentKey, alertsSeen: state.alertIds.length };
  },
  routes: [
    POST<AlertsState>("/eve/v1/alerts", async (request, { from }) => {
      const auth = await authenticate(request);
      if (auth instanceof Response) return auth;

      const text = await readBody(request, MAX_BODY_BYTES);
      if (text === null) return Response.json({ ok: false, error: "Body too large." }, { status: 413 });
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400 });
      }
      const parsed = AlertBatchSchema.safeParse(body);
      if (!parsed.success) {
        return Response.json({ ok: false, error: "Invalid alert batch.", issues: parsed.error.issues }, { status: 400 });
      }

      const { alerts } = parsed.data;
      const incidentKey = parsed.data.incidentKey ?? nightKey(new Date());
      const alertIds = alerts.map((a) => a.id);
      // A retried webhook carries the same set of ids, so the session ignores it.
      const idempotencyKey = `alerts:${sha256(JSON.stringify([...alertIds].sort())).toString("hex").slice(0, 40)}`;

      const delivery = await from(incidentAddress(incidentKey)).send(renderAlertFeed(alerts, incidentKey), {
        auth: { ...ALERT_FORWARDER, attributes: {} },
        idempotencyKey,
        title: `On-call incident ${incidentKey}`,
        state: { incidentKey, incoming: alertIds },
      });

      if (new URL(request.url).searchParams.get("wait") !== "1") {
        return Response.json(
          { ok: true, incidentKey, sessionId: delivery.sessionId, deliveryId: delivery.deliveryId },
          { status: 202 },
        );
      }
      let result;
      try {
        result = await delivery.result({ signal: request.signal });
      } catch (err) {
        if (request.signal.aborted) {
          return Response.json(
            { ok: false, incidentKey, sessionId: delivery.sessionId, status: "aborted", error: { code: "CLIENT_ABORTED", message: "Client disconnected before turn finished." } },
            { status: 499 },
          );
        }
        throw err;
      }
      if (result.error) {
        console.warn(`[alerts] ${incidentKey} error (${result.error.code}): ${result.error.message}`);
      }
      // Alert forwarders keep response bodies in their delivery logs, and a model
      // provider's error text can name the account. They get the code and id only; the
      // full message is in the server log, and a local dev caller still sees it.
      const error = result.error && (auth.authenticator === ALERT_FORWARDER.authenticator ? { code: result.error.code, id: result.error.id } : result.error);
      return Response.json({
        ok: result.status !== "failed",
        incidentKey,
        sessionId: result.sessionId,
        outcome: result.outcome,
        status: result.status,
        reply: result.reply ?? null,
        error: error ?? null,
      });
    }),

    GET<AlertsState>("/eve/v1/alerts/:incidentKey", async (request, { resolveSession, params }) => {
      const auth = await authenticateRead(request);
      if (auth instanceof Response) return auth;
      const incidentKey = params.incidentKey ?? "";
      const session = await resolveSession(incidentAddress(incidentKey));
      return Response.json({ ok: true, incidentKey, sessionId: session?.id ?? null });
    }),
  ],

  // The morning handoff schedule sends to `to(alerts, { incidentKey })`; this
  // continues that night's incident session, so the agent has the whole night.
  async receive({ message, target, ...send }, { from }) {
    const incidentKey = typeof target.incidentKey === "string" && target.incidentKey ? target.incidentKey : nightKey(new Date());
    return await from(incidentAddress(incidentKey)).send(message, { ...send, state: { incidentKey, incoming: [] } });
  },

  events: {
    // A custom channel has no outbound transport of its own. Replies to alert-feed
    // and scheduled turns go to ONCALL_NOTIFY_URL (a Slack-style incoming webhook)
    // when it is set; people chatting through the eve channel already see theirs.
    "content.completed"(event, ctx) {
      if (event.data.phase !== "reply" || event.data.kind !== "text") return;
      const caller = ctx.session.auth.current;
      const unattended = caller?.authenticator === ALERT_FORWARDER.authenticator || isScheduleAuth(caller);
      const text = String(event.data.value ?? "").trim();
      const incidentKey = ctx.channel.state.incidentKey ?? "unknown";
      console.info(`[alerts] ${incidentKey} reply (${text.length} chars)${unattended ? "" : " to a person"}`);
      if (!unattended || !text) return;
      const sent = notify(`[${incidentKey}] ${text}`);
      if (sent) ctx.waitUntil(sent);
    },
    // On the alert feed, silence means "noise". A turn that failed (model down, sign-in
    // expired) must not look like that, so say it failed and point at the pager.
    "turn.settled"(event, ctx) {
      if (event.data.outcome !== "failed") return;
      const caller = ctx.session.auth.current;
      const unattended = caller?.authenticator === ALERT_FORWARDER.authenticator || isScheduleAuth(caller);
      const incidentKey = ctx.channel.state.incidentKey ?? "unknown";
      console.warn(`[alerts] ${incidentKey} turn failed${unattended ? "" : " (a person's turn)"}`);
      if (!unattended) return;
      const sent = notify(`[${incidentKey}] The copilot could not triage the latest alerts: its turn failed. Check the pager yourself.`);
      if (sent) ctx.waitUntil(sent);
    },
  },
});
