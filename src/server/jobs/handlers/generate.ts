import { getDb } from "../../db";
import { ApiError } from "../../errors";
import { runGeneration, type ArtifactRef } from "../../artifacts/service";
import { getLlmProvider, resolveLlmConfig } from "../../llm/config";
import { LlmError } from "../../llm/types";
import { registerJob } from "../registry";

/** Write the skill files, checklist and report. Finished files are saved as they complete, so a stopped run keeps them. */
export function registerGenerateJob(): void {
  registerJob("generate", async (ctx) => {
    if (ctx.projectId === null) throw new Error("Generate job needs a project.");
    const db = getDb();
    const cfg = resolveLlmConfig(db);
    const provider = getLlmProvider(db, cfg);
    const only = (ctx.payload.only as ArtifactRef | null | undefined) ?? null;
    ctx.log("info", `Generating ${only ? only.slug : "all files"} with ${cfg.models.strong} and ${cfg.models.bulk}...`);
    ctx.setDetails({ phase: "generating" });
    try {
      const r = await runGeneration(db, ctx.projectId, provider, cfg, { only, overwriteEdited: ctx.payload.overwriteEdited === true }, {
        onProgress: (done, total, current) => {
          ctx.setDetails({ phase: "generating", current });
          ctx.reportProgress(done, total);
        },
        checkpoint: () => ctx.throwIfStopped(),
        log: (level, message) => ctx.log(level, message),
      });
      ctx.setDetails({ phase: "done", ...r });
      ctx.log("info", `Generated ${r.generated} files (about $${r.costUsd.toFixed(3)}); ${r.skippedEdited} skipped because you edited them, ${r.failed} failed, ${r.invalid} need a look.`);
      if (r.failed > 0 && r.generated === 0) throw new Error(`Nothing could be generated (${r.failed} failed). See the job log.`);
    } catch (err) {
      if (err instanceof LlmError || err instanceof ApiError) throw new Error(err.message);
      throw err;
    }
  });
}
