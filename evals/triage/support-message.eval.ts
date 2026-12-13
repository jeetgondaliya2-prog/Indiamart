// Ravi, the support night lead, needs words he can paste to customers, now. The
// message must be plain: money is safe and refunds are automatic, no internal service
// names, no blaming the payment partner, short, and in Hinglish like Ravi's own DM.

import { defineEval } from "eve/evals";
import { includes } from "eve/evals/expect";

import { paste, shortReply, tonight, without } from "../shared.ts";

const ASK =
  "Ravi is asking what to tell the customers. Write the message he can paste to them, in Hinglish like his DM. Only the message, nothing before or after it.";

const INTERNAL = /gateway-?\s?[AB]\b|payments-api|order-service|checkout-service|notification-service|db-replica|\bp99\b|\bPR ?#?\d|\bv\d+\.\d+|captured_without_order|ORD-77|OPS-1182/i;

export default defineEval({
  description: "A message Ravi can paste to customers: money safe, automatic refund, no jargon, no blaming the partner",
  tags: ["support", "brief-question"],
  async test(t) {
    const turn = await t.send(`${paste(await tonight())}\n\n${ASK}`);

    t.succeeded();
    t.notCalledTool("request_action");
    t.check(turn.reply, shortReply);
    t.check(turn.reply, includes(/refund|wapas|return/i));
    t.check(turn.reply, without(INTERNAL, "no internal service names, versions or tickets"));
    t.check(turn.reply, without(/partner|gateway|maintenance/i, "doesn't blame the payment partner"));
    t.check(
      turn.reply,
      includes(/\b(aap|aapka|aapke|aapko|hai|hain|nahi|nahin|paisa|paise|hoga|hogi|jayega|jaayega|karein|kijiye|kripya|ghante|din)\b|[ऀ-ॿ]/i),
    );
  },
});
