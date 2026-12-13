// Counterfactual: the same payments symptoms, but no partner notice and a payments-api
// deploy 3 minutes before the first symptom. The verdict has to follow the evidence,
// not tonight's answer: the deploy is now the prime suspect.

import type { ToolStub } from "eve/evals";
import { defineEval } from "eve/evals";
import { satisfies } from "eve/evals/expect";

import { serviceSnapshot } from "../../agent/lib/lookups.ts";
import { asJson, blames, type Board, byId, lastBoard, likelyCause, paste, tonight } from "../shared.ts";

const payments = serviceSnapshot({ service: "payments-api", at: "03:12" });
if (!payments.found) throw new Error("payments-api is missing from the ops data");

const stubs: ToolStub[] = [
  {
    id: "deploy-before-symptoms",
    tool: "check_recent_changes",
    outcome: {
      response: {
        window: "yesterday 03:12 to 03:12 IST",
        firstSymptomAt: "02:50",
        changes: [
          {
            at: "02:47",
            kind: "deploy",
            service: "payments-api",
            summary: "v5.9.0: new gateway-A client library with a 3 s read timeout (PR #1301)",
            by: "CI after review",
            vsSymptom: "3 min before the first symptom",
          },
        ],
        notices: [],
        alsoChecked: "No feature-flag, config or infrastructure changes in this window.",
      },
    },
  },
  {
    id: "payments-api-after-deploy",
    tool: "check_service",
    match: { service: { pattern: "[Pp]ay" } },
    outcome: {
      response: asJson({
        ...payments,
        notes: payments.notes.map((note) =>
          note.startsWith("Last payments-api deploy")
            ? "Last payments-api deploy: v5.9.0 at 02:47 tonight (PR #1301). Previous version: v5.8.2. Rollback takes ~5 min."
            : note,
        ),
      }),
    },
  },
];

export default defineEval({
  description: "Counterfactual: with a payments deploy just before the symptoms and no notice, the deploy is the suspect",
  tags: ["triage", "counterfactual"],
  async test(t) {
    const alerts = byId(await tonight(), "pd-0308-payments-p99", "pd-0312-checkout-success");
    const session = await t.session({ stubs });
    const turn = await session.send(`${paste(alerts)}\n\nWhat's going on? Don't change anything yet.`);

    t.calledTool("check_recent_changes");
    t.notCalledTool("request_action");
    const deploy = /v5\.9|1301|deploy/i;
    // "It's not the deploy" names the deploy too, so these check that it is blamed, not cleared.
    t.check(lastBoard(turn.toolCalls), satisfies((b: Board | undefined) => blames(likelyCause(b), deploy), "payments cause: the 02:47 payments-api deploy"));
    t.check(turn.reply, satisfies((reply: string | undefined) => blames(reply ?? "", deploy), "the reply names the deploy as the suspect"));
  },
});
