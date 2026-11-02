import { getDb } from "../../db";
import { ApiError } from "../../errors";
import { runClassification } from "../../classify/service";
import { getLlmProvider, resolveLlmConfig } from "../../llm/config";
import { LlmError } from "../../llm/types";
import { registerJob } from "../registry";
import { JobStopSignal } from "../types";

/** Classify every kept comment against the locked taxonomy. Resumable: finished labels are cached, so a re-run only does the rest. */
export function registerClassifyJob(): void {
  registerJob("classify", async (ctx) => {
    if (ctx.projectId === null) throw new Error("Classify job needs a project.");
    const db = getDb();
    const maxComments = (ctx.payload.maxComments as number | null | undefined) ?? null;
    const cfg = resolveLlmConfig(db);
    const provider = getLlmProvider(db, cfg);
    ctx.log("info", `Classifying with ${cfg.models.bulk}...`);
    ctx.setDetails({ phase: "classifying", model: cfg.models.bulk });

    try {
      const r = await runClassification(db, ctx.projectId, provider, cfg, { maxComments }, {
        onProgress: (done, total) => ctx.reportProgress(done, total),
        checkpoint: () => ctx.throwIfStopped(),
        onFailure: (id, err) => ctx.recordFailure(`comment ${id}`, err),
        log: (level, message) => ctx.log(level, message),
      });
      ctx.setDetails({ phase: r.budgetPaused ? "budget" : "done", ...r });

      if (r.budgetPaused) {
        ctx.log(
          "warn",
          `Stopped at the budget cap after ${r.classified} comments (about $${r.costUsd.toFixed(2)} spent); ${r.remaining} are still unlabelled. Raise the cap in Settings, then resume.`,
        );
        throw new JobStopSignal("pause");
      }
      ctx.log("info", `Classified ${r.classified} comments in ${r.calls} calls (about $${r.costUsd.toFixed(3)}); ${r.lowConfidence} low-confidence filed under Unclear, ${r.failed} failed.`);
    } catch (err) {
      if (err instanceof LlmError || err instanceof ApiError) throw new Error(err.message);
      throw err;
    }
  });
}
