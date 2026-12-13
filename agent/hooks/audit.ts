// Audit trail written by code, not by the model: every incident-board update, every
// production action (requested, denied, approved, simulated) and every alert the
// agent decided to keep quiet about. One JSON line per fact in the server log
// (`eve logs` on Vercel). Hooks only observe; they never block or change a reply.

import { call } from "eve/events";
import { defineHook } from "eve/hooks";

const AUDITED_TOOLS = new Set(["update_incident_board", "request_action", "no_reply"]);

function audit(entry: Record<string, unknown>) {
  console.info(`[audit] ${JSON.stringify(entry)}`);
}

export default defineHook({
  events: {
    "call.settled"(event, ctx) {
      try {
        const observed = call(ctx.view, event.data.callId);
        if (!observed || !AUDITED_TOOLS.has(observed.name)) return;
        audit({
          at: ctx.now.toISOString(),
          session: ctx.session.id,
          caller: ctx.session.auth.current?.principalId ?? null,
          tool: observed.name,
          outcome: event.data.outcome,
          input: observed.input ?? null,
          ...(event.data.outcome === "completed" ? { output: event.data.output ?? null } : {}),
          // A rejected call says who rejected it (cause) and why (error), for example the
          // rule that refuses production actions from the alert feed.
          ...(event.data.cause ? { cause: event.data.cause } : {}),
          ...(event.data.outcome !== "completed" && event.data.error?.message ? { error: event.data.error.message } : {}),
          ...(event.data.reason ? { reason: event.data.reason } : {}),
        });
      } catch (error) {
        console.warn("[audit] could not record call", error);
      }
    },
    "interaction.settled"(event, ctx) {
      try {
        audit({
          at: ctx.now.toISOString(),
          session: ctx.session.id,
          caller: ctx.session.auth.current?.principalId ?? null,
          interaction: event.data.interactionId,
          outcome: event.data.outcome,
          response: event.data.response ?? null,
        });
      } catch (error) {
        console.warn("[audit] could not record interaction", error);
      }
    },
  },
});
