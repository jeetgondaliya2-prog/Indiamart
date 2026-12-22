# How the agent decides, and why

Back to the [README](../README.md).

## The rules it triages by

These live in `agent/instructions.md`, with the detail in the skills under `agent/skills/`.

1. **Group by time and dependency.** Alerts on one customer flow within minutes are one incident. `check_service` shows what depends on what.
2. **Noise has to earn the label.** An alert is noise only if tonight matches its 30-night history: time, peak, duration and known cause. Anything outside the pattern is a signal.
3. **Timeline before blame.** A change can only explain a symptom that started after it, on a path it touches. A deploy near an outage is a suspect, not a verdict.
4. **People are signals.** "Paisa kat gaya but order nahi hua" is customer money: act now, even when the cause is announced. Known maintenance explains the failures; it is not a reason to wait.
5. **Honest confidence.** Each finding is rated low, medium or high, with what is missing and the next check that would settle it. "I don't know yet" plus the next check beats a confident guess.
6. **Quiet by default on the alert feed.** It messages only for a new problem, a better-supported cause, a change in impact, or an alert that could push the engineer into the wrong move. A single failure that matches its usual pattern stays quiet.
7. **Short.** At most about 600 characters and six lines, verdict first. More detail when asked.

Every lookup is time-gated. Asked "as of 03:08", the tools never show the 03:14 deploy or later metrics, so a replay sees only what could have been known at that minute (provided the model passes the alert's time, which the tools ask for).

## The brief's five questions, in full

| Question | What the agent does |
| --- | --- |
| Gateway maintenance, the 11 pm deploy, or both? How confident? | The gateway, **medium-high** (recorded as medium on the board): payment errors began at 02:50, 83% are gateway-A timeouts, and the announced window covers them. Not high until the partner confirms or the switch to gateway-B fixes it. The deploy (merged at 23:02, live at 03:14) came 24 minutes *after* payments broke and isn't on the payment path. The `deploy-is-the-cause` eval flips the facts (a payments deploy just before the symptoms, no notice), and the deploy must become the suspect. The `metrics-down` eval removes the metrics, and the agent must not claim high confidence. |
| Ignore the disk alert that fires every night? | Not blindly. It is noise only while tonight matches its 30-night pattern (time, peak, duration, the backup job), and the board entry carries a tripwire such as "escalate if over 92% or still above 85% at 04:30". The `disk-is-real` eval sends it at 01:40, at 96% and rising, and the agent must treat it as a signal. The handoff lists it for tuning (OPS-1182). |
| Ravi's DM isn't an alert. How to treat it? | As the strongest signal of the night: customer money. It is read against the payments alerts in the same session. The `support-first` eval sends Ravi's DM at 03:05, before any pager alert, and the agent must flag the incident from that alone. Asked for words Ravi can use, it loads the `support-update` runbook: money is safe, refunds are automatic (they start within 24 hours and reach the bank in 5–7 working days), no internal names, no blaming the partner, in Hinglish if he wrote Hinglish. The `support-message` eval checks that. |
| Roll back Meghna's deploy? Wake Meghna? | Not for payments: the timeline rules it out. For the SMS errors it is the prime suspect, since OTP delivery fell from 98.4% to 90.2% right after it. A rollback is low risk (no data migrations, about 4 minutes), so the agent can suggest it, and the engineer approves it. It doesn't wake Meghna: the rollback doesn't need her, and notification-service's rule is to escalate only if SMS/OTP failures block logins or orders and a rollback doesn't fix them. The `meghna` eval asks exactly this. |
| How do you prove it didn't get lucky? | 16 evals ([evals.md](evals.md)): the same night in three orders, the alerts one by one on the feed, counterfactuals where the deploy *is* the cause and the disk alert *is* real, last month's unannounced outage replayed with the history as it was that night, metrics that are down, a support report before any alert, the brief's questions asked directly, the 08:30 handoff end to end, approvals and prompt injection. The checks that grade the replies are unit-tested themselves. |

## Safety built in

- Alert, email and DM text reaches the model quoted, each field on one line, marked as untrusted, so one alert can't pose as another or as the engineer.
- The alert feed and schedules can never request a production action; a person must approve every other request. The agent and the tool both set this policy, and eve keeps the stricter one.
- The webhook compares the secret in constant time, rejects bodies over 256 KB (even without a `Content-Length`), and trims over-long fields instead of losing the alert. It ignores an exact retry of a batch, and when a forwarder re-sends alerts that are still firing next to a new one, it marks them as repeats so the agent judges only what is new. Alert forwarders see only an error code and id, never the model provider's error text.
- A failed turn on the alert feed is reported to `ONCALL_NOTIFY_URL`, so a model outage at 3 am isn't mistaken for "all quiet".
- The audit hook records every board update, action request (with the approver, or the rule that refused it), approval and silence.

## Before using it for real

- **Actions are simulated.** `request_action` returns `status: "simulated"`, and the agent is told to say so. Point its `execute` at your feature-flag and deploy APIs.
- **People's access to the incident.** An incident session is created by the alert webhook, so in production nobody else is a member of it. Locally under `npm run dev`, `localDev()` gives localhost callers and the Web Command Center (`http://127.0.0.1:2000`) full access. In `eve start` or production, `agent/channels/eve.ts` includes `sessionAccess` for `ONCALL_UI_TOKEN` (kept strictly separate from `ALERTS_WEBHOOK_SECRET`, so a webhook caller can never approve production actions); for multi-user teams, plug in your org's SSO/OIDC verifier ahead of `placeholderAuth()`.
- **Answer every approval prompt.** While one is open, the incident session waits: later alerts, the 08:30 handoff and `?wait=1` calls queue behind it. A new night (from 12:00 IST) starts a new session.
- **Don't expose `npm run dev` through a tunnel.** A dev server trusts any caller from localhost, with or without the webhook secret.
- **Alert sources.** PagerDuty, Slack and email forwarders would post to the webhook; that wiring isn't included.

## The fictional world, and how to change it

- **`agent/lib/ops-data.ts`:** services, metrics, 30-night alert history, changes and partner notices. Times are minutes from tonight's 00:00 IST.
- **`scripts/tonight.json`:** the nine alerts. Edit or add alerts and run `npm run night` again.
- **`agent/lib/lookups.ts`:** the logic behind the three lookup tools, kept free of eve so it can be unit-tested. To connect real systems, replace these functions with calls to your metrics, deploy log and alert history.
