import { getDb } from "../../db";
import { getLlmProvider, resolveLlmConfig } from "../../llm/config";
import { LlmError } from "../../llm/types";
import { ApiError } from "../../errors";
import { runDiscovery, runSplit, type TaxonomyJobMode } from "../../taxonomy/service";
import { registerJob } from "../registry";

/** Taxonomy discovery and category splits: each is one (slow) Gemini call, so they run as jobs and never block the UI. */
export function registerTaxonomyJob(): void {
  registerJob("taxonomy", async (ctx) => {
    if (ctx.projectId === null) throw new Error("Taxonomy job needs a project.");
    const db = getDb();
    const { mode, categoryId } = ctx.payload as { mode: TaxonomyJobMode; categoryId?: number };
    const cfg = resolveLlmConfig(db);
    const provider = getLlmProvider(db, cfg);
    ctx.reportProgress(0, 3);

    try {
      if (mode === "split") {
        if (!categoryId) throw new Error("Split needs a category.");
        ctx.log("info", `Asking ${cfg.models.strong} to split the category into narrower ones...`);
        const r = await runSplit(db, ctx.projectId, categoryId, provider, cfg);
        ctx.reportProgress(3, 3);
        ctx.setDetails({ created: r.created, costUsd: r.costUsd });
        ctx.log("info", `Split into: ${r.created.join(", ")} (cost about $${r.costUsd.toFixed(3)}).`);
        return;
      }

      const labels = { sampling: "Sampling comments...", asking: `Asking ${cfg.models.strong} to propose categories (this can take a minute)...`, saving: "Saving proposed categories..." };
      let stage = 0;
      const r = await runDiscovery(db, ctx.projectId, provider, cfg, {
        beforeSave: () => ctx.throwIfStopped(),
        onStage: (s) => {
          ctx.log("info", labels[s]);
          ctx.reportProgress(++stage, 3);
        },
      });
      ctx.reportProgress(3, 3);
      ctx.setDetails({ ...r });
      ctx.log("info", `Proposed ${r.categories} categories from ${r.sampleSize} sampled comments (${r.unclear} unclear). Cost about $${r.costUsd.toFixed(3)}.`);
    } catch (err) {
      // Make the failure readable in the UI; the runner records the message on the job.
      if (err instanceof LlmError || err instanceof ApiError) throw new Error(err.message);
      throw err;
    }
  });
}
