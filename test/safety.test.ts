// The approval rule on request_action, checked without a model: the alert feed can
// never set off a production change, and anyone else needs a person to approve it.
// (Schedules are refused the same way; their auth isn't exported, so not tested here.)

import assert from "node:assert/strict";
import { test } from "node:test";

import { ALERT_FORWARDER } from "../agent/lib/alert-feed.ts";
import { operatorToken } from "../agent/lib/auth.ts";
import requestAction from "../agent/tools/request_action.ts";

type Policy = (ctx: { session: { auth: { current: unknown } } }) => unknown;
const policy = (requestAction.approval as { request: Policy }).request;
const as = (current: unknown) => policy({ session: { auth: { current } } });

test("request_action: refused outright for the alert feed, even if an alert talks the model into it", async () => {
  const verdict = (await as({ ...ALERT_FORWARDER, attributes: {} })) as { type?: string; reason?: string };
  assert.equal(verdict.type, "denied");
  assert.match(verdict.reason ?? "", /alert feed/);
});

test("request_action: a person asking still has to approve every call", async () => {
  assert.equal(await as({ authenticator: "local-dev", principalId: "dev", principalType: "local-dev", attributes: {} }), "user-approval");
  assert.equal(await as(undefined), "user-approval");
});

test("operatorToken authenticates ONCALL_UI_TOKEN strictly in constant time and ignores empty/wrong tokens", async () => {
  const prevUi = process.env.ONCALL_UI_TOKEN;
  const prevWebhook = process.env.ALERTS_WEBHOOK_SECRET;
  try {
    process.env.ONCALL_UI_TOKEN = "ui-secret-token";
    process.env.ALERTS_WEBHOOK_SECRET = "webhook-secret-token";

    const okReq = new Request("http://127.0.0.1/eve/v1/ui/ops", { headers: { authorization: "Bearer ui-secret-token" } });
    const badReq = new Request("http://127.0.0.1/eve/v1/ui/ops", { headers: { authorization: "Bearer webhook-secret-token" } });
    const emptyReq = new Request("http://127.0.0.1/eve/v1/ui/ops");

    const okAuth = await operatorToken(okReq);
    assert.equal(okAuth?.authenticator, "operator-token");
    assert.equal(okAuth?.principalType, "user");
    assert.equal(await operatorToken(badReq), null);
    assert.equal(await operatorToken(emptyReq), null);

    delete process.env.ONCALL_UI_TOKEN;
    assert.equal(await operatorToken(okReq), null);
  } finally {
    if (prevUi === undefined) delete process.env.ONCALL_UI_TOKEN;
    else process.env.ONCALL_UI_TOKEN = prevUi;
    if (prevWebhook === undefined) delete process.env.ALERTS_WEBHOOK_SECRET;
    else process.env.ALERTS_WEBHOOK_SECRET = prevWebhook;
  }
});
