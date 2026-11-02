import { latestGenerateJob, listArtifacts } from "@/server/artifacts/service";
import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { toJobView } from "@/server/jobs/view";
import { budgetStatus } from "@/server/llm/usage";
import { getProject } from "@/server/projects";

export const dynamic = "force-dynamic";

/** State of the Generate step: latest job and the current files (without their content). */
export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    getProject(id);
    const db = getDb();
    const job = latestGenerateJob(id, db);
    return Response.json({
      job: job ? toJobView(job) : null,
      files: listArtifacts(db, id).map(({ content, ...rest }) => ({ ...rest, chars: content.length })),
      budget: budgetStatus(db, id, 0),
    });
  } catch (err) {
    return errorResponse(err);
  }
}
