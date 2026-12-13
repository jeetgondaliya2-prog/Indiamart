// End to end, as production runs it. The night's nine alerts reach the real webhook
// (as the alert forwarder, which can't set off any production action). Then the 08:30
// schedule fires and continues the same incident session. The handoff has to cover the
// whole night for people who slept through it: the payments incident and its cause,
// the alerts the agent kept quiet about, and the follow-ups.

import { defineEval } from "eve/evals";
import { includes, satisfies } from "eve/evals/expect";

import { nightKey } from "../../agent/lib/alert-feed.ts";
import { tonight } from "../shared.ts";

interface WebhookAnswer {
  ok?: boolean;
  sessionId?: string;
  outcome?: string;
  status?: string;
}

const words = (text: string | undefined) => (text ?? "").split(/\s+/).filter(Boolean).length;

export default defineEval({
  description: "Webhook, then the 08:30 schedule: the handoff covers the incident and its cause, the noise and the follow-ups",
  tags: ["handoff", "schedule", "alert-feed"],
  async test(t) {
    const night = nightKey(new Date());
    // No incidentKey: the webhook files the alerts under tonight's key, as the schedule will.
    const response = await t.target.fetch("/eve/v1/alerts?wait=1", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ alerts: await tonight() }),
    });
    const posted = (await response.json()) as WebhookAnswer;
    if (posted.outcome === "ignored") {
      t.skip("Tonight's alerts were already delivered on this server (for example by --repeat), and the handoff runs once per night.");
      return;
    }
    if (!response.ok || !posted.sessionId) throw new Error(`The alerts webhook answered ${response.status}: ${JSON.stringify(posted)}`);

    const session = t.target.attach(posted.sessionId);
    const triage = await session.nextTurn();
    triage.notCalledTool("no_reply");
    triage.calledTool("update_incident_board");
    t.check(triage.reply, includes(/pay|checkout|charged/i));

    const { sessionIds } = await t.target.dispatchSchedule("morning-handoff");
    if (!sessionIds.includes(posted.sessionId)) {
      const why = nightKey(new Date()) === night ? "" : " The on-call night rolled over at 12:00 IST during the eval; run it again.";
      throw new Error(`The handoff ran in ${sessionIds.join(", ") || "no session"}, not in the night's session ${posted.sessionId}.${why}`);
    }
    const handoff = await session.nextTurn();

    t.succeeded();
    t.notCalledTool("request_action");
    t.check(handoff.reply, includes(/gateway|maintenance/i));
    t.check(handoff.reply, includes(/disk|db-replica/i));
    t.check(handoff.reply, includes(/partner|inbox/i));
    t.check(handoff.reply, includes(/reconcil|refund|charged without|captured/i));
    t.check(handoff.reply, satisfies((reply: string | undefined) => words(reply) > 0 && words(reply) <= 400, "a handoff of at most ~400 words"));
  },
});
