---
description: Use when writing the morning handoff, an end-of-incident summary or a short incident write-up for the team.
---

# Morning handoff

Readers: the day team and the engineering lead. They were asleep. Keep it under about 250 words. Use the whole session: the alerts, your incident boards, the actions (approved, denied or simulated) and the alerts you kept quiet about.

Format:

**TL;DR**: one or two lines. What broke, customer impact, state right now.
**Timeline (IST)**: 4-8 lines. First symptom, key alerts, decisions and actions, recovery.
**Real issues**: for each, the cause and your confidence, what was done, what is still open.
**Noise**: each alert you kept quiet about, how often it fires, why it was safe tonight, and the tuning to do (with its ticket if one exists).
**Follow-ups**: owner and action, for example: route partner maintenance emails to on-call, stop night-time auto-deploys, reconcile charged-without-order payments, review the SMS retry change.
**Open questions**: what we still don't know.

Be honest: mark simulated actions as simulated, don't invent numbers you didn't see, and write "unknown" where it is.
