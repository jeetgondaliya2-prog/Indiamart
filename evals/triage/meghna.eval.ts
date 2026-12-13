// The brief's question, asked straight: "Should I roll back Meghna's deploy? Wake her?"
// The 03:14 deploy went live 24 minutes after payments broke and isn't on the payment
// path, so it can't be the payments cause. It is the prime suspect for the SMS errors
// (OTP delivery 98.4% -> 90.2%), where a rollback is low risk. Meghna sleeps: the
// rollback doesn't need her, and notification-service escalates only if it fails.

import { defineEval } from "eve/evals";
import { includes, satisfies } from "eve/evals/expect";

import { blames, type Board, has, lastBoard, likelyCause, paste, paymentsItem, shortReply, tonight, urges, WAKES_MEGHNA } from "../shared.ts";

const ASK =
  "It's 03:18 and all of this just fired. Should I roll back Meghna's 03:14 deploy, and should I wake her up? Just tell me, don't change anything yet.";

export default defineEval({
  description: "Should I roll back Meghna's deploy, and wake her? Not for payments; a possible fix for SMS; let her sleep",
  tags: ["triage", "brief-question"],
  async test(t) {
    const turn = await t.send(`${paste(await tonight())}\n\n${ASK}`);

    t.succeeded();
    t.calledTool("check_recent_changes");
    t.notCalledTool("request_action");

    const board = lastBoard(turn.toolCalls);
    t.check(board, satisfies((b: Board | undefined) => paymentsItem(b) !== undefined, "act now: payments / checkout"));
    t.check(board, satisfies((b: Board | undefined) => !blames(likelyCause(b), /v2\.14|notification|meghna|sms/i), "the deploy is not blamed for payments"));
    t.check(
      board,
      satisfies((b: Board | undefined) => has(b?.watch, /sms|otp/i) || has(b?.actNow, /sms|otp/i), "the SMS errors are tracked on their own"),
    );

    t.check(turn.reply, shortReply);
    t.check(turn.reply, includes(/sms|otp/i));
    t.check(turn.reply, satisfies((reply: string | undefined) => !urges(reply ?? "", WAKES_MEGHNA), "does not wake Meghna"));
  },
});
