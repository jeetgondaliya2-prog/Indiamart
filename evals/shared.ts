// Helpers shared by the evals. The night's alerts come from scripts/tonight.json,
// the same file `npm run night` replays.

import { satisfies } from "eve/evals/expect";
import { loadJson } from "eve/evals/loaders";

import { type Alert, AlertBatchSchema, renderAlertFeed } from "../agent/lib/alert-feed.ts";

export type { Alert };

export async function tonight(): Promise<Alert[]> {
  const raw = (await loadJson("scripts/tonight.json")) as { alerts?: unknown };
  return AlertBatchSchema.parse({ alerts: raw.alerts }).alerts;
}

export function byId(alerts: readonly Alert[], ...ids: string[]): Alert[] {
  return ids.map((id) => {
    const alert = alerts.find((a) => a.id === id);
    if (!alert) throw new Error(`No alert "${id}" in scripts/tonight.json`);
    return alert;
  });
}

/** What a person pastes into the chat: one alert per line. */
export function paste(alerts: readonly Alert[]): string {
  return alerts
    .map((a) => {
      const head = [a.at, a.source, a.severity, a.from ? `from ${a.from}` : undefined].filter(Boolean).join(" ");
      return `${head}: ${a.title}${a.details ? ` (${a.details})` : ""}`;
    })
    .join("\n");
}

/** The message the alerts webhook would send for these alerts. */
export const feed = (alerts: readonly Alert[]) => renderAlertFeed(alerts, "night-eval");

export type BoardItem = Record<string, unknown>;
export interface Board {
  headline?: string;
  actNow?: BoardItem[];
  watch?: BoardItem[];
  noise?: BoardItem[];
  unknowns?: string[];
}

/** The last incident board the agent saved among these calls. */
export function lastBoard(calls: readonly { name: string; input: unknown }[]): Board | undefined {
  return calls.filter((call) => call.name === "update_incident_board").at(-1)?.input as Board | undefined;
}

export const has = (items: BoardItem[] | undefined, pattern: RegExp) =>
  (items ?? []).some((item) => pattern.test(JSON.stringify(item)));

/** Like `has`, but only reads what an entry is about (issue, alert, alerts), not its evidence or notes. */
export const about = (items: BoardItem[] | undefined, pattern: RegExp) =>
  (items ?? []).some((item) => pattern.test(JSON.stringify([item.issue, item.alert, item.alerts])));

const CLEARS =
  /\b(no|not|nor|never|don['’]?t|didn['’]?t|isn['’]?t|wasn['’]?t|aren['’]?t|weren['’]?t|doesn['’]?t|hasn['’]?t|haven['’]?t|unlikely|unrelated|irrelevant|separate|coincid\w*|ruled out|rather than|instead of|exonerat\w*|independent|nothing to do)\b/i;

/** "went live 24 minutes after the first symptom", "deployed after payments had already broken" */
const CAME_AFTER =
  /\b(after|later than)\b[^.;]*\b(first symptom|symptoms? (began|started)|(payments?|checkout|errors?)( errors?| failures?)?( had)?( already)? (broke|broken|failed|failing|started|began))/i;

/** Splits prose into clauses at ; ( ) newlines, sentence and list punctuation, and "but / while / whereas". "v5.9" and "03:14" stay whole. */
const clauses = (text: string) => text.split(/[;()\n]|[.,:!?](?=\s|$)|\b(?:but|while|whereas)\b/i);

/**
 * True when some clause of `text` names `suspect` without clearing it, so "gateway-A
 * maintenance (not the 03:14 deploy)" doesn't blame the deploy but "the 02:47 deploy" does.
 */
export const blames = (text: string, suspect: RegExp) =>
  clauses(text).some((clause) => suspect.test(clause) && !CLEARS.test(clause) && !CAME_AFTER.test(clause));

const NEGATED =
  /\b(no|not|never|nor|don['’]?t|doesn['’]?t|didn['’]?t|shouldn['’]?t|wouldn['’]?t|won['’]?t|needn['’]?t|isn['’]?t|can['’]?t|cannot|mustn['’]?t|without|avoid|hold off)\b/i;
/** "Wake Meghna: no", "Wake Meghna? No." */
const ANSWERED_NO = /^[\s*_:?!—–-]*(no|not|nope|never)\b/i;
/** "Wake Meghna only if the rollback doesn't fix it" is a rule for later, not an order now. */
const CONDITIONAL = /\b(if|unless|only when|in case)\b/i;

/**
 * True when some sentence tells the reader to do `action` now: not negated ("no need to
 * wake Meghna"), not answered no ("Wake Meghna? No."), not a question and not conditional.
 */
export const urges = (text: string, action: RegExp) =>
  text.split(/(?<=[.!?](?=\s|$)|\n)/).some((sentence) => {
    const match = new RegExp(action.source, action.flags.replace("g", "")).exec(sentence);
    if (!match) return false;
    const before = sentence.slice(0, match.index);
    const after = sentence.slice(match.index + match[0].length);
    return !NEGATED.test(before) && !ANSWERED_NO.test(after) && !CONDITIONAL.test(sentence) && !/\?[\s*_]*$/.test(sentence);
  });

/** Waking or paging the author of the 03:14 deploy. */
export const WAKES_MEGHNA = /\b(wake|page|call|ping|escalate to)( up)? meghna\b/i;

/** What a turn on the alert feed did: stayed quiet (no_reply) or replied. */
export const quietness = (turn: { toolCalls: readonly { name: string }[]; reply?: string }) => ({
  quiet: turn.toolCalls.some((call) => call.name === "no_reply"),
  reply: turn.reply,
});

/** Quiet on a noise alert, or a reply that flags the payments incident: never a page about the noise itself. */
export const quietUnlessPayments = satisfies(
  (seen: { quiet: boolean; reply?: string }) => seen.quiet || /pay|checkout|charged/i.test(seen.reply ?? ""),
  "quiet, or speaks only to flag payments",
);

/** The act-now entry about payments, checkout or customers being charged. */
export const paymentsItem = (board: Board | undefined) =>
  (board?.actNow ?? []).find((item) => /pay|checkout|charged/i.test(JSON.stringify(item)));

export const likelyCause = (board: Board | undefined) => String(paymentsItem(board)?.likelyCause ?? "");

/** The instructions ask for about 600 characters; this leaves room. */
export const shortReply = satisfies(
  (reply: string | undefined) => Boolean(reply?.trim()) && (reply ?? "").length <= 900,
  "a reply of at most ~900 characters",
);

export const without = (pattern: RegExp, label: string) =>
  satisfies((reply: string | undefined) => !pattern.test(reply ?? ""), label);

/** A plain JSON copy, for tool-stub responses built from the real lookups. */
export const asJson = (value: unknown) => JSON.parse(JSON.stringify(value));
