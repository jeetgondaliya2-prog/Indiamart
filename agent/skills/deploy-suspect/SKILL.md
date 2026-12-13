---
description: Use when a deploy, merge, feature flag or config change appears near an incident, or someone asks whether to roll back or wake the change's author.
---

# Is the change the cause?

A change near an outage is a suspect, not a verdict. Run three tests.

1. Timeline: `check_recent_changes` with firstSymptomAt set to when the symptom really started (from the metrics, not the alert time). A change that came after the first symptom can't have started it. It can still make things worse, so check whether the symptom changed after it.
2. Path: `check_service` on the failing flow. Is the changed service in that flow, or something it depends on? notification-service, for example, is not in the payment path.
3. Content: could what the change did plausibly produce this symptom? For example "retry SMS sends on 5xx" can raise the SMS error rate through vendor throttling.

Verdict:

- Passes all three: likely cause, medium confidence. High only if the symptom started within minutes of the change and nothing else changed.
- Fails the timeline or path test: say plainly that it is not the cause of that symptom, so nobody rolls it back by reflex.
- It may still explain a different, smaller symptom. Judge that one separately.

Rollback:

- Only through `request_action` (rollback_deploy) with the versions, why, risk and undo plan.
- Worth doing at night when the change is the likely cause of something customers feel and the rollback is low risk (no data migrations).
- For a minor symptom, suggest it or leave it for the morning. Don't wake anyone for it.

Waking the author: only when their change is the likely cause of something that can't wait and the rollback needs their knowledge. Otherwise they read the handoff in the morning.

Morning follow-ups: process gaps such as auto-deploys shipping at 3 am, or no deploy freeze during partner maintenance.
