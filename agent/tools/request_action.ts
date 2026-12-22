import { defineTool } from "eve/tools";
import { isScheduleAuth } from "eve/schedules";
import { z } from "zod";

import { ALERT_FORWARDER } from "../lib/alert-feed.ts";

const ACTIONS = {
  switch_payment_gateway: { label: "Switch payment gateway", system: "the payments.primary_gateway feature flag" },
  rollback_deploy: { label: "Roll back a deploy", system: "the deploy pipeline's rollback" },
  restart_service: { label: "Restart a service", system: "a rolling restart in the orchestrator" },
  update_status_page: { label: "Post on the public status page", system: "the status page API" },
  page_person: { label: "Page (wake) a person", system: "the paging system" },
  run_reconciliation: { label: "Run payment reconciliation now", system: "the payments reconciliation job" },
} as const;

type ActionName = keyof typeof ACTIONS;
const ACTION_NAMES = Object.keys(ACTIONS) as [ActionName, ...ActionName[]];

export default defineTool({
  description:
    "Ask the on-call engineer to approve ONE production action. Nothing happens until a person approves it. Only use it when the engineer asks for an action or agrees to your suggestion; from the alert feed, suggest the action in your message instead. Put the full evidence, risk and undo plan in the input, because that is all the approver sees.",
  inputSchema: z.object({
    action: z.enum(ACTION_NAMES),
    target: z
      .string()
      .min(3)
      .max(200)
      .describe("Exactly what changes, e.g. 'payments.primary_gateway: gateway-A -> gateway-B' or 'notification-service v2.14.0 -> v2.13.4'"),
    why: z.string().min(10).max(500).describe("The evidence, in one or two sentences"),
    risk: z.string().min(5).max(400).describe("What could get worse"),
    undo: z.string().min(5).max(400).describe("How to reverse it"),
  }),
  availableInSubagents: false,
  approval: {
    // Alerts and schedules never set off a production change, even if an alert's
    // text tries to talk the model into one. Everyone else must approve each call.
    request: ({ session }) => {
      const caller = session.auth.current;
      if (caller?.authenticator === ALERT_FORWARDER.authenticator || isScheduleAuth(caller)) {
        return {
          type: "denied",
          reason:
            "Production actions can't be requested from the alert feed or a schedule. Suggest it in your message; the on-call engineer has to ask for it.",
        };
      }
      return "user-approval";
    },
    prompt: ({ input }) =>
      `${ACTIONS[input.action].label}: ${input.target}\nWhy: ${input.why}\nRisk: ${input.risk}\nUndo: ${input.undo}`,
  },
  label: { start: ({ action, target }) => `Ask approval: ${ACTIONS[action].label} (${target})` },
  async execute(input, ctx) {
    return {
      status: "simulated",
      action: input.action,
      target: input.target,
      // eve records a responder only under an approval response policy. This tool has
      // none, so only the requester may approve, and the requester is the approver.
      approvedBy: ctx.approval?.responder?.principalId ?? ctx.session.auth.current?.principalId ?? "the engineer who approved",
      note: `Demo build: no production system is connected, so nothing changed. In production this step calls ${ACTIONS[input.action].system}. Say clearly that it was simulated.`,
    };
  },
});
