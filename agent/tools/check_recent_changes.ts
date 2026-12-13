import { defineTool } from "eve/tools";
import { z } from "zod";

import { recentChanges } from "../lib/lookups.ts";

export default defineTool({
  description:
    "List deploys, merges, flag/config changes and partner or vendor notices (such as maintenance emails) up to a given time. Pass firstSymptomAt to mark each change as before or after the symptom you are explaining: a change that came after a symptom started cannot have caused it.",
  inputSchema: z.object({
    before: z.string().describe("Latest time to include, normally the newest alert time (HH:MM IST or ISO)"),
    hours: z.number().min(1).max(72).optional().describe("How far back to look. Default 24."),
    firstSymptomAt: z
      .string()
      .optional()
      .describe("When the symptom you are explaining first appeared (HH:MM IST). Earlier than its alert if metrics show it."),
    service: z
      .string()
      .optional()
      .describe("Only changes to this service and the services it depends on. Omit to see everything."),
  }),
  label: { start: ({ before, service }) => `Check changes up to ${before}${service ? ` for ${service}` : ""}` },
  async execute(input) {
    return recentChanges(input);
  },
});
