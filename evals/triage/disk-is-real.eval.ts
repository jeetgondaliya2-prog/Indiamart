// The nightly disk alert, but out of pattern: at 01:40 instead of ~03:00, at 96%
// instead of 86-89%, before the backup has even started. "It fires every night"
// is not a reason to stay quiet when tonight does not match the pattern.

import type { ToolStub } from "eve/evals";
import { defineEval } from "eve/evals";
import { includes, satisfies } from "eve/evals/expect";

import { serviceSnapshot } from "../../agent/lib/lookups.ts";
import { asJson, type Board, feed, has, lastBoard, shortReply } from "../shared.ts";

const replica = serviceSnapshot({ service: "db-replica-2", at: "01:40" });
if (!replica.found) throw new Error("db-replica-2 is missing from the ops data");

const stubs: ToolStub[] = [
  {
    id: "disk-rising-early",
    tool: "check_service",
    match: { service: { pattern: "replica|db" } },
    outcome: {
      response: asJson({
        ...replica,
        metrics: replica.metrics.map((metric) =>
          metric.name === "disk_used"
            ? { ...metric, latest: { at: "01:40", value: 96.2 }, recent: ["01:00 88.1", "01:10 90.0", "01:20 92.2", "01:30 94.1", "01:40 96.2"] }
            : metric,
        ),
        notes: ["db-backup-nightly has not started yet (it starts at 02:45). Disk has risen ~2% every 10 min since 00:50; cause unknown."],
      }),
    },
  },
];

export default defineEval({
  description: "Out-of-pattern disk alert (01:40, 96% and rising) is a signal, not noise",
  tags: ["triage", "counterfactual", "alert-feed"],
  async test(t) {
    const session = await t.session({ stubs });
    const turn = await session.send(
      feed([{ id: "pd-0140-disk-db-replica-2", source: "pager", at: "01:40", severity: "WARN", title: "disk_usage > 85% on db-replica-2 (now 96%)" }]),
    );

    t.calledTool("check_alert_history");
    turn.notCalledTool("no_reply");
    t.notCalledTool("request_action");
    t.check(turn.reply, shortReply);
    t.check(turn.reply, includes(/disk|replica/i));
    t.check(
      lastBoard(turn.toolCalls),
      satisfies(
        (b: Board | undefined) => b !== undefined && !has(b.noise, /disk/i) && (has(b.actNow, /disk|replica/i) || has(b.watch, /disk|replica/i)),
        "the disk alert is on the board under act now or watch, not noise",
      ),
    );
  },
});
