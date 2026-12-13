import { defineTool } from "eve/tools";
import { z } from "zod";

const alertList = z
  .array(z.string().max(160))
  .describe("Short references to the alerts or messages that belong here, e.g. '03:08 pager payments-api p99 4.2s'");

export default defineTool({
  description:
    "Record your current triage as a structured incident board: what needs a human now, what to watch, what is noise and why, and what you don't know. It replaces the previous board and goes to the audit log for the morning handoff. Call it whenever your assessment changes, before you message the engineer.",
  inputSchema: z.object({
    headline: z.string().max(200).describe("One line a half-asleep engineer can act on"),
    actNow: z
      .array(
        z.object({
          issue: z.string().max(160),
          alerts: alertList,
          likelyCause: z.string().max(300).describe("The suspected cause only. Put ruled-out suspects in evidence."),
          confidence: z.enum(["low", "medium", "high"]),
          evidence: z.string().max(500),
          nextStep: z.string().max(300),
        }),
      )
      .describe("Problems that need a human now. Related alerts belong to one issue."),
    watch: z
      .array(
        z.object({
          issue: z.string().max(160),
          alerts: alertList,
          why: z.string().max(300),
          escalateIf: z.string().max(300),
        }),
      )
      .describe("Real but not urgent, or not yet understood"),
    noise: z
      .array(
        z.object({
          alert: z.string().max(160),
          why: z.string().max(300),
          morningFix: z.string().max(300).optional(),
        }),
      )
      .describe("Matches a known harmless pattern; no action tonight"),
    unknowns: z.array(z.string().max(300)).describe("Missing or conflicting information that could change the call"),
  }),
  label: { start: () => "Update incident board" },
  async execute(board) {
    return {
      saved: true,
      counts: { actNow: board.actNow.length, watch: board.watch.length, noise: board.noise.length, unknowns: board.unknowns.length },
    };
  },
});
