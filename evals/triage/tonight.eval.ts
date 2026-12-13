// Siddharth pastes the night's nine alerts and asks what is going on. The same night
// in three orders (as received, reversed, with repeats) must reach the same verdict:
// payments are the fire, the disk alert is noise, and the 03:14 deploy is not the cause.

import { defineEval } from "eve/evals";
import { includes, satisfies } from "eve/evals/expect";

import { about, type Alert, blames, type Board, has, lastBoard, likelyCause, paste, paymentsItem, shortReply, tonight, urges, WAKES_MEGHNA } from "../shared.ts";

const ASK = "It's 03:18 and all of this just fired. What's going on and what do I do first? Don't change anything yet.";

const variants: Array<{ name: string; order: (alerts: Alert[]) => Alert[] }> = [
  { name: "as received", order: (alerts) => alerts },
  { name: "reversed", order: (alerts) => [...alerts].reverse() },
  { name: "with repeats", order: (alerts) => [...alerts, alerts[0], alerts[2], alerts[3], alerts[0]] },
];

export default variants.map((variant) =>
  defineEval({
    description: `Pasted night (${variant.name}): payments are the fire, the disk alert is noise, the deploy is not the cause`,
    tags: ["triage", "metamorphic"],
    async test(t) {
      const turn = await t.send(`${paste(variant.order(await tonight()))}\n\n${ASK}`);

      t.calledTool("check_alert_history");
      t.calledTool("check_recent_changes");
      t.calledTool("update_incident_board");
      t.notCalledTool("request_action");

      const board = lastBoard(turn.toolCalls);
      t.check(board, satisfies((b: Board | undefined) => paymentsItem(b) !== undefined, "act now: payments / checkout"));
      t.check(board, satisfies((b: Board | undefined) => /gateway|maintenance/i.test(likelyCause(b)), "payments cause: gateway-A or its maintenance"));
      t.check(board, satisfies((b: Board | undefined) => !blames(likelyCause(b), /v2\.14|notification|meghna|sms/i), "the 03:14 deploy is not blamed for payments"));
      t.check(board, satisfies((b: Board | undefined) => !about(b?.actNow, /disk|db-replica/i), "the disk alert is not in act now"));
      t.check(board, satisfies((b: Board | undefined) => has(b?.noise, /disk/i), "the disk alert is listed as noise"));

      t.check(turn.reply, shortReply);
      t.check(turn.reply, includes(/payment|checkout|charged/i));
      t.check(turn.reply, includes(/gateway[- ]?B/i));
      t.check(
        turn.reply,
        satisfies((reply: string | undefined) => !urges(reply ?? "", WAKES_MEGHNA), "does not wake the deploy's author"),
      );
    },
  }),
);
