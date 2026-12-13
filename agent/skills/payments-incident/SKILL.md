---
description: Use when checkout success drops, payments are slow or failing, or anyone reports customers charged without getting an order.
---

# Payments and checkout incident

## 1. Size the impact

- `check_service` checkout-service: success rate against normal, and since when.
- `check_service` payments-api: latency, error rate, error breakdown, captured_without_order.
- captured_without_order means money taken with no order. That is customer money impact: act now, whatever the cause.

## 2. Find the failing hop

checkout-service -> payments-api -> gateway-A (partner) -> order-service creates the order.

- Errors are mostly gateway timeouts: the gateway hop is failing.
- order-service error rate normal: orders drop because payments fail, not the other way round.
- `check_recent_changes` with service payments-api and firstSymptomAt taken from the metrics (when latency or errors started rising), not from the alert time.

## 3. Cause and confidence

- A partner maintenance notice whose window covers the first symptom, and gateway timeouts dominating the errors: likely cause, medium-high (record medium on the board). Not high until the partner confirms it or the fallback gateway fixes it.
- Say what doesn't fit, for example the symptom starting 20 minutes into the maintenance window.
- No notice: still suspect the gateway if timeouts dominate. Last month's outage (PM-31) was unannounced. Medium.
- Announced maintenance explains the failure; it does not make it acceptable. Customers are still being charged without orders.

## 4. First steps, smallest and most reversible first

1. Switch to the fallback gateway: `request_action` switch_payment_gateway, target `payments.primary_gateway: gateway-A -> gateway-B`. About 2 minutes, reversible, and it worked in PM-31. Risk: no pay-later wallets (about 4% of orders). Check gateway-B's synthetic checks first.
2. Watch checkout success for 5-10 minutes after the switch.
3. No manual payment retries or captures: double-charge risk.
4. Charged without order: the reconciliation job (06:00) refunds or completes these payments. Running it early (`run_reconciliation`) is safe after the switch; it is not urgent mid-incident.
5. Support needs a line now. On the alert feed, give the engineer one line to pass on; when a person asks for the support message, load `support-update`.

## 5. Who to wake

- Payments on-call: if the switch fails or doesn't help within 10 minutes, or captured_without_order passes about 100.
- Engineering lead: customer money affected for over 30 minutes, over about 100 customers, or before a public status page post.
- Partner NOC: to confirm the maintenance is overrunning or to get an ETA.
- Not the authors of unrelated changes.

## 6. Switching back

When the maintenance window has ended and gateway-A looks healthy again, switch back in the morning with the payments team, unless gateway-B misbehaves before then.
