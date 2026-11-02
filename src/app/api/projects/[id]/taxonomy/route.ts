import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { toJobView } from "@/server/jobs/view";
import { budgetStatus } from "@/server/llm/usage";
import { getProject } from "@/server/projects";
import { getTaxonomy, latestTaxonomyJob } from "@/server/taxonomy/service";

export const dynamic = "force-dynamic";

/** Proposed categories (with example counts), lock state, and the latest discovery/split job. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    getProject(id);
    const db = getDb();
    const job = latestTaxonomyJob(id, db);
    return Response.json({ ...getTaxonomy(db, id), job: job ? toJobView(job) : null, budget: budgetStatus(db, id, 0) });
  } catch (err) {
    return errorResponse(err);
  }
}
