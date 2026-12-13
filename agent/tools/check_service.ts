import { defineTool } from "eve/tools";
import { z } from "zod";

import { serviceSnapshot } from "../lib/lookups.ts";

export default defineTool({
  description:
    "Look at one service as of a given time: recent metrics against their normal baseline, what it depends on and what depends on it, which customer flows it sits in, who owns it, who is on call, when to escalate, and what data is missing.",
  inputSchema: z.object({
    service: z
      .string()
      .describe(
        "Service name, e.g. checkout-service, payments-api, order-service, notification-service, db-replica-2, gateway-A, gateway-B",
      ),
    at: z.string().describe("Read the data as of this time, normally the newest alert time (HH:MM IST or ISO)"),
  }),
  label: { start: ({ service, at }) => `Check ${service} as of ${at}` },
  async execute(input) {
    return serviceSnapshot(input);
  },
});
