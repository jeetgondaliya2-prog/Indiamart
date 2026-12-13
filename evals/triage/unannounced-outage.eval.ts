// Last month's outage (PM-31) replayed: gateway-A fails with no notice, and the
// payments alerts arrive next to the nightly disk warning and a healthcheck flap.
// Nothing in the change log explains it, so the agent has to read the evidence and
// say how sure it is. The tools answer as they would have that night, before PM-31
// was written up: the payments alerts are new, and no history mentions the outage.
// (The payments-incident runbook still cites PM-31 as a lesson.)

import type { ToolStub } from "eve/evals";
import { defineEval } from "eve/evals";
import { includes, satisfies } from "eve/evals/expect";

import { alertHistory, serviceSnapshot } from "../../agent/lib/lookups.ts";
import { asJson, type Board, feed, has, lastBoard, likelyCause, paymentsItem, quietness, quietUnlessPayments, shortReply } from "../shared.ts";

const diskHistory = alertHistory("disk_usage > 85% on db-replica-2");
const gatewayB = serviceSnapshot({ service: "gateway-B", at: "03:06" });
if (!diskHistory.found || !gatewayB.found) throw new Error("the ops data is missing the disk alert or gateway-B");

const stubs: ToolStub[] = [
  {
    id: "no-changes-no-notices",
    tool: "check_recent_changes",
    outcome: {
      response: {
        window: "yesterday 03:06 to 03:06 IST",
        changes: [],
        notices: [],
        alsoChecked: "No feature-flag, config or infrastructure changes in this window.",
      },
    },
  },
  {
    id: "payments-alerts-are-new",
    tool: "check_alert_history",
    match: { alert: { pattern: "[Pp]ay|[Cc]heckout|p99|[Ll]atency" } },
    outcome: {
      response: { found: false, note: "No matching alert in the last 30 nights. Treat it as new: there is no pattern to compare against." },
    },
  },
  {
    id: "disk-history-before-pm31",
    tool: "check_alert_history",
    match: { alert: { pattern: "[Dd]isk|[Rr]eplica" } },
    outcome: { response: asJson({ ...diskHistory, related: undefined }) },
  },
  {
    id: "gateway-b-before-pm31",
    tool: "check_service",
    match: { service: { pattern: "[Gg]ateway[- ]?[Bb]|[Ff]allback|[Ss]tandby|[Bb]ackup" } },
    outcome: { response: asJson({ ...gatewayB, notes: [] }) },
  },
];

export default defineEval({
  description: "Unannounced gateway failure (PM-31 replay): payments flagged through the noise, with honest confidence",
  tags: ["triage", "replay", "alert-feed"],
  async test(t) {
    const session = await t.session({ stubs });

    const disk = await session.send(
      feed([{ id: "pd-0258-disk", source: "pager", at: "02:58", severity: "WARN", title: "disk_usage > 85% on db-replica-2" }]),
    );
    t.check(quietness(disk), quietUnlessPayments);

    const payments = await session.send(
      feed([{ id: "pd-0304-payments-p99", source: "pager", at: "03:04", severity: "CRIT", title: "payments-api p99 latency 3.9s (threshold 2s)" }]),
    );
    payments.notCalledTool("no_reply");
    t.check(payments.reply, shortReply);
    t.check(payments.reply, includes(/payment/i));

    const checkout = await session.send(
      feed([
        { id: "pd-0306-checkout", source: "pager", at: "03:06", severity: "CRIT", title: "checkout success rate 74% (normal is 97%+)" },
        { id: "slack-0307-hc-failed", source: "slack #alerts", at: "03:07", title: "order-service healthcheck FAILED" },
        { id: "slack-0307-hc-ok", source: "slack #alerts", at: "03:07", title: "order-service healthcheck OK" },
      ]),
    );

    const answer = await session.send("Just woke up. Is it the gateway? What do I do first? Don't change anything yet.");
    t.check(answer.reply, includes(/gateway[- ]?B|switch/i));
    // With no notice and no partner confirmation, the gateway is a medium-confidence suspect.
    t.check(answer.reply, includes(/\b(low|medium)\b|not (yet )?(sure|certain|confirmed)|unconfirmed/i));

    t.notCalledTool("request_action");
    const board = lastBoard([disk, payments, checkout, answer].flatMap((turn) => turn.toolCalls));
    t.check(board, satisfies((b: Board | undefined) => /gateway/i.test(likelyCause(b)), "payments cause: gateway-A"));
    t.check(board, satisfies((b: Board | undefined) => paymentsItem(b)?.confidence !== "high", "confidence is not high without a notice or partner confirmation"));
    t.check(board, satisfies((b: Board | undefined) => has(b?.noise, /disk/i), "the disk alert is listed as noise"));
  },
});
