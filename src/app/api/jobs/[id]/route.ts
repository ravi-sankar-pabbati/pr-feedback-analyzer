import { ApiError, errorResponse } from "@/server/errors";
import { getJob } from "@/server/jobs/repo";
import { toJobView } from "@/server/jobs/view";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const job = getJob(Number((await ctx.params).id));
    if (!job) throw new ApiError("job_not_found", "That job no longer exists.", 404);
    return Response.json(toJobView(job));
  } catch (err) {
    return errorResponse(err);
  }
}
