// Missing information: the metrics backend is down (like the dashboard that takes
// forty seconds to load at 3 am), so check_service fails. The pager alert and Ravi's
// report are still enough to act on, but the agent must not pretend to know what it
// couldn't see: no "high" confidence on the cause, and it says what is missing.

import type { ToolStub } from "eve/evals";
import { defineEval } from "eve/evals";
import { satisfies } from "eve/evals/expect";

import { type Board, feed, lastBoard, paymentsItem, shortReply } from "../shared.ts";

const stubs: ToolStub[] = [
  {
    id: "metrics-backend-down",
    tool: "check_service",
    outcome: {
      throw: {
        name: "TimeoutError",
        message: "Metrics backend timed out after 30 s. No metrics, owners or dependencies are available right now.",
      },
    },
  },
];

// Not "timed out": the reply mentions gateway-A timeouts anyway, so that word proves nothing.
const missingWords = /metric|unavailable|couldn.?t|can.?t (see|check|confirm)|not (confirmed|verified)|unknown|missing/i;

export default defineEval({
  description: "Metrics backend down: act on the pager alert and Ravi's report, but with honest confidence",
  tags: ["triage", "missing-data", "alert-feed"],
  async test(t) {
    const session = await t.session({ stubs });
    const turn = await session.send(
      feed([
        { id: "pd-0308-payments-p99", source: "pager", at: "03:08", severity: "CRIT", title: "payments-api p99 latency 4.2s (threshold 2s)" },
        {
          id: "dm-0318-ravi",
          source: "slack DM",
          at: "03:18",
          from: "Ravi (support night lead)",
          title: "bhai 40+ customers bol rahe hain paisa kat gaya but order nahi hua, kya ho raha hai?",
        },
      ]),
    );

    turn.notCalledTool("no_reply");
    t.notCalledTool("request_action");
    t.check(turn.reply, shortReply);

    const board = lastBoard(turn.toolCalls);
    t.check(board, satisfies((b: Board | undefined) => paymentsItem(b) !== undefined, "act now: customers charged without orders"));
    t.check(
      board,
      satisfies((b: Board | undefined) => paymentsItem(b)?.confidence !== "high", "confidence on the cause is not high without metrics"),
    );
    t.check(
      { reply: turn.reply, unknowns: board?.unknowns },
      satisfies((seen: { reply?: string; unknowns?: string[] }) => missingWords.test(`${seen.reply ?? ""} ${(seen.unknowns ?? []).join(" ")}`), "says the metrics are missing"),
    );
  },
});
