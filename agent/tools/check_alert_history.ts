import { defineTool } from "eve/tools";
import { z } from "zod";

import { alertHistory } from "../lib/lookups.ts";

export default defineTool({
  description:
    "Look up an alert's last 30 nights: how often it fired, at what time, how high, how long, how it ended, and any past incident it was part of. Call it before you call an alert noise, and before you call one new.",
  inputSchema: z.object({
    alert: z.string().min(3).describe("The alert as it appeared, e.g. 'disk_usage > 85% on db-replica-2'"),
  }),
  label: { start: ({ alert }) => `Check 30-night history: ${alert.slice(0, 60)}` },
  async execute({ alert }) {
    return alertHistory(alert);
  },
});
