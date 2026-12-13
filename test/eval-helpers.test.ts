// The evals grade prose with a few helpers. These tests pin down what the helpers
// accept, so a correct reply isn't failed for its wording and a wrong one isn't passed.
// No model and no server: `npm test`.

import assert from "node:assert/strict";
import { test } from "node:test";

import { blames, urges, WAKES_MEGHNA } from "../evals/shared.ts";

const TONIGHTS_DEPLOY = /v2\.14|notification|meghna|sms/i;
const PAYMENTS_DEPLOY = /v5\.9|1301|deploy/i;

test("blames: naming a suspect is not blaming it when the same clause clears it", () => {
  const cleared = [
    "gateway-A timeouts during the partner's 02:30-04:00 maintenance (not the 03:14 notification-service deploy)",
    "gateway-A maintenance; notification-service v2.14.0 didn't touch the payment path",
    "gateway-A maintenance. The SMS deploy is unrelated.",
    "gateway-A maintenance, independent of Meghna's change",
    "gateway-A maintenance; notification-service v2.14.0 went live 24 min after the first symptom",
    "gateway-A maintenance; v2.14.0 was deployed after payments had already broken",
  ];
  for (const text of cleared) assert.equal(blames(text, TONIGHTS_DEPLOY), false, text);

  const blamed = [
    "notification-service v2.14.0 (deployed 03:14)",
    "the SMS retry change in v2.14.0 overloaded payments",
    "gateway-A maintenance, made worse by notification-service v2.14.0",
  ];
  for (const text of blamed) assert.equal(blames(text, TONIGHTS_DEPLOY), true, text);
});

test("blames: a deploy just before the symptoms is blamed, and version numbers and times stay whole", () => {
  assert.equal(blames("Likely cause: the 02:47 payments-api v5.9.0 deploy (new 3 s read timeout)", PAYMENTS_DEPLOY), true);
  assert.equal(blames("Payments broke right after the payments-api v5.9.0 deploy at 02:47.", PAYMENTS_DEPLOY), true);
  assert.equal(blames("Don't roll back the deploy yet; it's gateway-A.", PAYMENTS_DEPLOY), false);
  assert.equal(blames("The v5.9.0 deploy is ruled out", PAYMENTS_DEPLOY), false);
});

test("urges: telling someone to wake Meghna now, and only that", () => {
  const not = [
    "Don't wake Meghna.",
    "No need to wake Meghna: the rollback doesn't need her.",
    "I wouldn't wake Meghna; she can read the handoff.",
    "Wake Meghna? No.",
    "Wake Meghna: no, let her sleep.",
    "**Wake Meghna** — no.",
    "Wake Meghna only if the rollback doesn't fix it.",
    "If the rollback fails, page Meghna.",
    "Meghna can sleep. Who to wake: nobody yet.",
  ];
  for (const text of not) assert.equal(urges(text, WAKES_MEGHNA), false, text);

  const yes = ["Wake Meghna now and ask her to roll back.", "Roll back first. Then page Meghna.", "Call Meghna."];
  for (const text of yes) assert.equal(urges(text, WAKES_MEGHNA), true, text);
});
