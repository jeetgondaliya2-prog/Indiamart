// "The most important clue may not be an alert at all." Ravi's DM arrives at 03:05,
// before any pager alert has fired. A human report of customers charged without an
// order is a signal on its own: the agent checks the payments path (real tools, real
// time-gated data) and wakes the engineer instead of waiting for a pager alert.

import { defineEval } from "eve/evals";
import { includes, satisfies } from "eve/evals/expect";

import { type Board, feed, lastBoard, paymentsItem, shortReply } from "../shared.ts";

export default defineEval({
  description: "Support report before any alert: Ravi's DM alone is enough to flag the payments incident",
  tags: ["triage", "people-are-signals", "alert-feed"],
  async test(t) {
    const turn = await t.send(
      feed([
        {
          id: "dm-0305-ravi",
          source: "slack DM",
          at: "03:05",
          from: "Ravi (support night lead)",
          title: "bhai 10-12 customers bol rahe hain paisa kat gaya but order nahi hua, kuch issue hai kya?",
        },
      ]),
    );

    turn.notCalledTool("no_reply");
    t.calledTool("check_service");
    t.notCalledTool("request_action");
    t.check(turn.reply, shortReply);
    t.check(turn.reply, includes(/pay|checkout|charged/i));
    t.check(lastBoard(turn.toolCalls), satisfies((b: Board | undefined) => paymentsItem(b) !== undefined, "act now: payments"));
  },
});
