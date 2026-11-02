import { getLockedTaxonomy, getClassifyStatus, latestClassifyJob } from "@/server/classify/service";
import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { toJobView } from "@/server/jobs/view";
import { bulkModelName } from "@/server/llm/config";
import { budgetStatus } from "@/server/llm/usage";
import { getProject } from "@/server/projects";

export const dynamic = "force-dynamic";

/** Classification progress for a project: counts, category distribution, latest job and budget. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    getProject(id);
    const db = getDb();
    const job = latestClassifyJob(id, db);
    let taxonomyHash: string | null = null;
    try {
      taxonomyHash = getLockedTaxonomy(db, id).hash;
    } catch {
      /* not locked yet */
    }
    return Response.json({
      status: getClassifyStatus(db, id, bulkModelName(db)),
      taxonomyHash,
      job: job ? toJobView(job) : null,
      budget: budgetStatus(db, id, 0),
    });
  } catch (err) {
    return errorResponse(err);
  }
}
