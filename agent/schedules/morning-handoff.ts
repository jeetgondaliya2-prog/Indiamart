// 08:30 IST every day: continue last night's incident session and write the handoff
// for the day team, including the alerts the agent kept quiet about overnight.
// The reply goes wherever the alerts channel sends unattended replies
// (ONCALL_NOTIFY_URL) and stays on the session stream.

import { defineSchedule } from "eve/schedules";

import { nightKey } from "../lib/alert-feed.ts";
import alerts from "../channels/alerts.ts";

export default defineSchedule({
  cron: "30 8 * * *",
  timezone: "Asia/Kolkata",
  async run({ to, waitUntil, appAuth }) {
    const incidentKey = nightKey(new Date());
    waitUntil(
      to(alerts, { incidentKey }).send(
        "[scheduler] It is 08:30 IST. Write the morning handoff for the day team (load the morning-handoff skill). Cover the whole night, including the alerts you kept quiet about and why. If nothing fired, say so in one line.",
        { auth: appAuth, idempotencyKey: `morning-handoff:${incidentKey}` },
      ),
    );
  },
});
