#!/usr/bin/env node
// Replays tonight's alerts into the alerts webhook the way a pager or Slack bot
// would (alerts stamped with the same minute arrive together, as one burst), and prints what the agent did with each one: a message for
// the engineer, or why it stayed quiet. Then you can talk to the same incident
// session: ask questions, ask for an action, approve or deny it, or run the
// 08:30 morning-handoff schedule.
//
//   terminal 1:  npm run dev
//   terminal 2:  npm run night
//
// Options:
//   --url <base>     agent URL (default http://127.0.0.1:2000, or $EVE_URL)
//   --file <path>    alerts file (default scripts/tonight.json)
//   --key <key>      incident key (default: tonight's key, e.g. night-2026-12-09)
//   --no-chat        replay only
//   --one-by-one     send every alert on its own, even within the same minute
// ALERTS_WEBHOOK_SECRET, if set, is sent as a bearer token. It isn't needed on
// localhost under `eve dev`. Both variables are also read from .env.local.

import { readFile } from "node:fs/promises";
import process from "node:process";
import { createInterface } from "node:readline/promises";

// Read .env.local then .env like the dev server does; a variable already set in the shell wins.
for (const envName of ["../.env.local", "../.env"]) {
  try {
    process.loadEnvFile(new URL(envName, import.meta.url));
  } catch {}
}

const args = parseArgs(process.argv.slice(2));
// An empty EVE_URL= (as an env file can leave it) means the default too.
const base = String(args.url || process.env.EVE_URL?.trim() || "http://127.0.0.1:2000").replace(/\/$/, "");
const file = args.file ? String(args.file) : new URL("./tonight.json", import.meta.url);
const jsonHeaders = { "content-type": "application/json" };
const secret = process.env.ALERTS_WEBHOOK_SECRET;
const alertHeaders = secret ? { ...jsonHeaders, authorization: `Bearer ${secret}` } : jsonHeaders;
const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(base);

function parseArgs(list) {
  const out = {};
  for (let i = 0; i < list.length; i++) {
    if (!list[i].startsWith("--")) continue;
    const next = list[i + 1];
    if (next === undefined || next.startsWith("--")) out[list[i].slice(2)] = true;
    else out[list[i++].slice(2)] = next;
  }
  return out;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Same rule as agent/lib/alert-feed.ts: a night runs 12:00-11:59 IST. */
function nightKey(now) {
  const ist = new Date(now.getTime() + 330 * 60_000);
  if (ist.getUTCHours() < 12) ist.setUTCDate(ist.getUTCDate() - 1);
  return `night-${ist.toISOString().slice(0, 10)}`;
}

async function request(method, path, body, headers = jsonHeaders) {
  const response = await fetch(base + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {}
  if (!response.ok) {
    throw new Error(`${method} ${path} -> HTTP ${response.status} ${typeof data === "string" ? data : JSON.stringify(data)}`);
  }
  return data;
}

/** Every fact recorded on a session so far, oldest first. */
async function facts(sessionId) {
  const response = await fetch(`${base}/eve/v1/session/${sessionId}/stream?follow=false`, { headers: jsonHeaders });
  if (response.status === 401 || response.status === 403) {
    throw new Error(
      `reading the session stream -> HTTP ${response.status}. This server doesn't let this script read the incident session: npm run night is for "npm run dev" on this computer.`,
    );
  }
  if (!response.ok) throw new Error(`reading the session stream -> HTTP ${response.status}`);
  const out = [];
  for (const line of (await response.text()).split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(...(JSON.parse(line).facts ?? []));
    } catch {}
  }
  return out;
}

/** A delivery that no turn will answer: a repeat (same idempotency key) or one refused. */
const unanswered = (f) => f.type === "delivery.settled" && (f.data.outcome === "ignored" || f.data.outcome === "refused");

/** Waits until the session records a settled or paused turn (or an unanswered delivery) after `since`. */
async function waitForTurn(sessionId, since, timeoutMs = 240_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const fresh = (await facts(sessionId)).slice(since);
    if (fresh.some((f) => f.type === "turn.settled" || f.type === "turn.paused" || unanswered(f))) return fresh;
    await sleep(1000);
  }
  throw new Error("Timed out waiting for the agent.");
}

const indent = (text, prefix = "         ") =>
  String(text)
    .split("\n")
    .map((line) => prefix + line)
    .join("\n");

/** Prints what the agent did in a stretch of facts; returns approvals still waiting. */
function describe(fresh) {
  const used = [];
  for (const fact of fresh) {
    if (fact.type !== "call.requested") continue;
    const { kind, name } = fact.data.capability ?? {};
    if (kind === "skill") used.push(`skill ${name}`);
    else if (name && name !== "no_reply") used.push(name);
  }
  if (used.length) console.log(indent(`(${[...new Set(used)].join(", ")})`));

  for (const fact of fresh) {
    if (fact.type === "call.requested" && fact.data.capability?.name === "no_reply") {
      console.log(indent(`[quiet] ${fact.data.input?.reason ?? "no reason given"}`));
    }
    if (fact.type === "call.settled" && fact.data.outcome === "failed") {
      console.log(indent(`[tool failed] ${fact.data.error?.message ?? ""}`));
    }
    if (fact.type === "content.completed" && fact.data.phase === "reply" && fact.data.kind === "text") {
      console.log(indent(String(fact.data.value).trim(), "     >>  "));
    }
    if (unanswered(fact)) {
      console.log(indent(`(${fact.data.outcome}${fact.data.reason ? `: ${fact.data.reason}` : ""})`));
    }
    if (fact.type === "turn.settled" && fact.data.outcome && fact.data.outcome !== "completed") {
      const error = fact.data.error;
      console.log(indent(`[turn ${fact.data.outcome}] ${error ? `${error.code}: ${error.message}` : ""}`.trimEnd()));
      if (error?.hint) console.log(indent(error.hint));
      if (/login|sign.?in|model connection|auth/i.test(`${error?.code} ${error?.message} ${error?.hint}`)) {
        console.log(indent('Reconnect the model: type /login in the window running "npm run dev" (not here) and pick the access you use.'));
      }
      if (fact.data.outcome === "failed") process.exitCode = 1;
    }
  }
  const settled = new Set(fresh.filter((f) => f.type === "interaction.settled").map((f) => f.data.interactionId));
  return fresh.filter((f) => f.type === "interaction.opened" && !settled.has(f.data.interactionId));
}

/** Consecutive alerts with the same minute go out together, like a real burst. */
function bursts(alerts) {
  if (args["one-by-one"]) return alerts.map((alert) => [alert]);
  const out = [];
  for (const alert of alerts) {
    const last = out.at(-1);
    if (last && alert.at && last[0].at === alert.at) last.push(alert);
    else out.push([alert]);
  }
  return out;
}

async function replay(alerts, incidentKey) {
  console.log(`\n== Replaying ${alerts.length} alerts into incident ${incidentKey} at ${base} ==\n`);
  let sessionId = null;
  let seen = 0;
  for (const batch of bursts(alerts)) {
    for (const alert of batch) {
      console.log(`${alert.at ?? "--:--"}  ${alert.source}${alert.severity ? ` ${alert.severity}` : ""}  ${alert.title}`);
    }
    const started = Date.now();
    const result = await request("POST", "/eve/v1/alerts?wait=1", { incidentKey, alerts: batch }, alertHeaders);
    sessionId = result.sessionId;
    if (result.outcome === "ignored") {
      console.log(indent("(ignored: already delivered to this incident)"));
      continue;
    }
    const all = await facts(sessionId);
    describe(all.slice(seen));
    seen = all.length;
    console.log(indent(`${((Date.now() - started) / 1000).toFixed(1)} s`, "         ~ "));
    if (result.status === "failed") {
      throw new Error("The agent could not answer, so the replay stopped here. Fix the error above, then run npm run night again.");
    }
  }
  return sessionId;
}

async function answerApprovals(rl, sessionId, pending) {
  while (pending.length) {
    const open = pending[0];
    console.log(`\n  APPROVAL NEEDED\n${indent(open.data.request?.prompt ?? "(no prompt)", "  | ")}`);
    const answer = (await rl.question("  Approve? [y/N, or type a reason to deny] ")).trim();
    const approve = /^(y|yes|approve)$/i.test(answer);
    const note = !approve && answer && !/^no?$/i.test(answer) ? answer : undefined;
    const since = (await facts(sessionId)).length;
    await request("POST", `/eve/v1/session/${sessionId}`, {
      answers: [{ interactionId: open.data.interactionId, optionId: approve ? "approve" : "deny", ...(note ? { text: note } : {}) }],
    });
    pending = describe(await waitForTurn(sessionId, since));
  }
}

async function chat(sessionId) {
  console.log(
    "\n== You are in the incident session. Type a message, '/handoff' to run the 08:30 morning-handoff schedule now, or 'exit'. ==",
  );
  console.log("   Try: what do I do first?  |  switch payments to gateway-B  |  draft a reply for Ravi  |  should I wake Meghna?");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  // Ctrl+C leaves at once, even while waiting for the agent.
  rl.on("SIGINT", () => {
    rl.close();
    process.exit(130);
  });
  try {
    for (;;) {
      let line;
      try {
        line = (await rl.question("\nyou> ")).trim();
      } catch {
        break;
      }
      if (!line) continue;
      if (/^(exit|quit)$/i.test(line)) break;
      const since = (await facts(sessionId)).length;
      let target = sessionId;
      let from = since;
      if (line === "/handoff") {
        const fired = await request("POST", "/eve/v1/dev/schedules/morning-handoff");
        if (fired.sessionIds?.[0] && fired.sessionIds[0] !== sessionId) {
          target = fired.sessionIds[0];
          from = 0;
          console.log(indent(`(the schedule ran in session ${target}: its incident key is ${nightKey(new Date())}, not this replay's)`));
        }
      } else {
        await request("POST", `/eve/v1/session/${sessionId}`, { message: line });
      }
      const fresh = await waitForTurn(target, from);
      if (line === "/handoff" && !fresh.some((f) => f.type === "turn.started") && fresh.some(unanswered)) {
        console.log(indent("(skipped: the morning handoff already ran for this incident; the schedule sends it once per night)"));
        continue;
      }
      const pending = describe(fresh);
      if (target === sessionId) await answerApprovals(rl, sessionId, pending);
    }
  } finally {
    rl.close();
  }
}

async function main() {
  const { alerts } = JSON.parse(await readFile(file, "utf8"));
  let incidentKey = args.key ? String(args.key) : nightKey(new Date());

  // A replay re-sends the same alert ids, which the incident session would ignore
  // as duplicates. Start from a clean session: end the old one on a local dev
  // server, or pick a fresh key anywhere else.
  const existing = await request("GET", `/eve/v1/alerts/${encodeURIComponent(incidentKey)}`, undefined, alertHeaders);
  if (existing.sessionId) {
    const ended =
      isLocal && !args.key
        ? await request("POST", `/eve/v1/session/${existing.sessionId}/end`, {}).then(
            () => true,
            () => false,
          )
        : false;
    if (ended) console.log(`(ended the previous session for ${incidentKey} so the replay starts clean)`);
    else incidentKey = `${incidentKey}-replay-${Date.now().toString(36)}`;
  }

  const sessionId = await replay(alerts, incidentKey);
  console.log(`\nIncident ${incidentKey} -> session ${sessionId}`);
  if (!args["no-chat"] && sessionId) await chat(sessionId);
}

main().catch((error) => {
  console.error(`\n${error.message}`);
  // Nothing answers, or another program does: the agent always answers its first request (GET /eve/v1/alerts/<key>).
  const unreachable = /fetch failed|ECONNREFUSED/i.test(String(error.message) + String(error.cause ?? ""));
  const otherProgram = /^GET \/eve\/v1\/alerts\/\S* -> HTTP 404\b/.test(String(error.message));
  if (unreachable || otherProgram) {
    const what = unreachable ? `Is the agent running? Start it with "npm run dev". This looked for it at ${base}.` : `Something other than this agent answers at ${base}.`;
    console.error(`${what} If port 2000 was taken when npm run dev started, it uses the next free port up to 2009 (with PORT set, only that port): then run, for example, npm run night -- --url http://127.0.0.1:2001`);
  }
  process.exit(1);
});
