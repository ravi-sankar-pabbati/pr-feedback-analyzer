import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { getFilterSummary, latestFilterJob } from "@/server/filter/service";
import { toJobView } from "@/server/jobs/view";
import { getProject } from "@/server/projects";

export const dynamic = "force-dynamic";

/** Filter summary (counts, reasons, bot accounts) plus the latest filter job. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    getProject(id);
    const db = getDb();
    const job = latestFilterJob(id, db);
    return Response.json({ summary: getFilterSummary(db, id), job: job ? toJobView(job) : null });
  } catch (err) {
    return errorResponse(err);
  }
}
