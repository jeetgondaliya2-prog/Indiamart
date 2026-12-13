---
description: Use when an alert fires often, fires on a schedule (such as during nightly backups) or flaps, before deciding it is noise.
---

# Repeat and scheduled alerts

An alert that fires every night is noise only while tonight looks like every other night. Last month the real payments outage started right next to this kind of warning.

1. `check_alert_history` for the alert: usual time, peak, duration, and how it ended.
2. `check_service` for the resource as of the newest alert: value against the usual peak, still rising or flattening, inside the usual window, and whether the job behind it (for example db-backup-nightly) is running as usual.
3. It is noise only if all of these hold:
   - same time window, and the value is within the usual peak
   - the known cause is running (backup job, cache rebuild)
   - nothing else is wrong on the same host, and the service's own error rate is normal. A failure elsewhere on the same customer flow (payments failing upstream of orders) doesn't make a known flap a signal; give it its own verdict.
4. It is a signal if any of these is true: value above the usual peak or near a hard limit (disk over about 95%), growing faster than usual, outside its window, not cleared by its usual time, or other symptoms on the same host.
5. Noise: no page, and no message from the alert feed. Put it on the board as noise with a morning fix:
   - Scheduled job: mute it during the job window, or alert on time-to-full instead of a fixed threshold.
   - Flap that recovers in under 2 minutes: alert only when it stays failed for 3+ minutes or repeats 3+ times in 15 minutes.
   - Name the existing ticket, if any, so it finally gets done.
6. Leave a tripwire in the noise entry's `why`, for example "escalate if disk goes over 92% or is still above 85% at 04:30".
