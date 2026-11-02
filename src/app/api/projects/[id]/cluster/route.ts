import { clusterState, latestClusterJob, resolveParams } from "@/server/cluster/service";
import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { toJobView } from "@/server/jobs/view";
import { budgetStatus } from "@/server/llm/usage";
import { getProject } from "@/server/projects";

export const dynamic = "force-dynamic";

/** State of the grouping step: latest job, how many groups exist, whether labels changed since, and the parameters last used. */
export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    getProject(id);
    const db = getDb();
    const job = latestClusterJob(id, db);
    return Response.json({
      job: job ? toJobView(job) : null,
      state: clusterState(db, id),
      params: resolveParams((job?.payload as { params?: object } | null)?.params),
      budget: budgetStatus(db, id, 0),
    });
  } catch (err) {
    return errorResponse(err);
  }
}
