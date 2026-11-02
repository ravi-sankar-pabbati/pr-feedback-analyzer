import { getDb } from "../../db";
import { ApiError } from "../../errors";
import { runClustering, resolveParams } from "../../cluster/service";
import { getLlmProvider, resolveLlmConfig } from "../../llm/config";
import { LlmError } from "../../llm/types";
import { registerJob } from "../registry";

/** Embed the classified comments, group similar ones within each category, and name the groups. Embeddings are cached, so a re-run is cheap. */
export function registerClusterJob(): void {
  registerJob("cluster", async (ctx) => {
    if (ctx.projectId === null) throw new Error("Cluster job needs a project.");
    const db = getDb();
    const cfg = resolveLlmConfig(db);
    const provider = getLlmProvider(db, cfg);
    const params = resolveParams(ctx.payload.params as object | undefined);
    ctx.log("info", `Grouping similar comments (embeddings: ${cfg.models.embedding}, naming: ${cfg.models.strong})...`);
    ctx.setDetails({ phase: "embedding", ...params });
    try {
      const r = await runClustering(db, ctx.projectId, provider, cfg, params, {
        onProgress: (done, total, phase) => {
          ctx.setDetails({ phase, ...params });
          ctx.reportProgress(done, total);
        },
        checkpoint: () => ctx.throwIfStopped(),
        log: (level, message) => ctx.log(level, message),
      });
      ctx.setDetails({ phase: "done", ...params, ...r });
      ctx.log("info", `Found ${r.clusters} repeated mistakes covering ${r.clustered} of ${r.eligible} comments (${r.embedded} newly embedded, about $${r.costUsd.toFixed(3)}).`);
    } catch (err) {
      if (err instanceof LlmError || err instanceof ApiError) throw new Error(err.message);
      throw err;
    }
  });
}
