import { createHash, timingSafeEqual } from "node:crypto";

import { type AuthFn, extractBearerToken } from "eve/channels/auth";

export const sha256 = (value: string) => createHash("sha256").update(value).digest();

/**
 * Optional bearer token (ONCALL_UI_TOKEN) for self-hosted `eve start` or deployed UI
 * access. Strictly separate from ALERTS_WEBHOOK_SECRET so webhook callers can never
 * impersonate a human engineer or approve production actions.
 */
export const operatorToken: AuthFn<Request> = (request) => {
  const expected = process.env.ONCALL_UI_TOKEN?.trim();
  const given = extractBearerToken(request.headers.get("authorization"));
  if (!expected || !given) return null;
  return timingSafeEqual(sha256(given), sha256(expected))
    ? { authenticator: "operator-token", principalType: "user", principalId: "oncall-operator", attributes: {} }
    : null;
};
