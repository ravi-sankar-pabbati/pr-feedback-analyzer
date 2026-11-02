import { getDb } from "../../db";
import { runFilter } from "../../filter/service";
import { registerJob } from "../registry";

/** Noise filter + bot detection over every comment of a project. Fast and idempotent, so it simply re-runs if interrupted. */
export function registerFilterJob(): void {
  registerJob("filter", async (ctx) => {
    if (ctx.projectId === null) throw new Error("Filter job needs a project.");
    const db = getDb();
    ctx.log("info", "Applying noise rules and bot detection...");
    const result = runFilter(db, ctx.projectId, {
      onProgress: (done, total) => {
        ctx.reportProgress(done, total);
        ctx.throwIfStopped();
      },
    });
    ctx.reportProgress(result.processed, result.processed);
    ctx.setDetails({ result });
    ctx.log(
      "info",
      `Filtered ${result.processed} comments: ${result.substantive} kept, ${result.noise} excluded as noise, ${result.bots} from bots/AI.`,
    );
  });
}
