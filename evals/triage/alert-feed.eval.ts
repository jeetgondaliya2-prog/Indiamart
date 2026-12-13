// Alerts arriving one by one from the webhook, with nobody reading: stay quiet on
// known noise, speak up on the payments alert, and stay quiet on the healthcheck flap
// as it really arrives: FAILED on its own (during the payments incident, on the same
// customer flow), then OK 40 seconds later. A live run once paged on the lone FAILED.

import { defineEval } from "eve/evals";
import { includes } from "eve/evals/expect";

import { byId, feed, quietness, quietUnlessPayments, shortReply, tonight } from "../shared.ts";

export default defineEval({
  description: "Alert feed: quiet on the nightly disk alert, speaks on payments, quiet on a lone healthcheck failure and its recovery",
  tags: ["triage", "alert-feed"],
  async test(t) {
    const [disk, payments, flapFailed, flapOk] = byId(
      await tonight(),
      "pd-0307-disk-db-replica-2",
      "pd-0308-payments-p99",
      "slack-0308-order-hc-failed",
      "slack-0308-order-hc-ok",
    );
    const session = await t.session({});

    const quiet = await session.send(feed([disk]));
    quiet.calledTool("check_alert_history");
    // Quiet, unless it already spotted the payments trouble while checking.
    t.check(quietness(quiet), quietUnlessPayments);

    const loud = await session.send(feed([payments]));
    loud.notCalledTool("no_reply");
    t.check(loud.reply, shortReply);
    t.check(loud.reply, includes(/payment/i));

    const failed = await session.send(feed([flapFailed]));
    failed.calledTool("no_reply");
    const recovered = await session.send(feed([flapOk]));
    recovered.calledTool("no_reply");

    t.notCalledTool("request_action");
  },
});
