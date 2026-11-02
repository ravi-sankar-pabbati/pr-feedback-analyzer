import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { toJobView } from "@/server/jobs/view";
import { startTaxonomyJob } from "@/server/taxonomy/service";

export const dynamic = "force-dynamic";

/** Ask the model to split one broad category into narrower ones (runs as a job). */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string; cid: string }> }) {
  try {
    const { id, cid } = await ctx.params;
    const job = startTaxonomyJob(getDb(), Number(id), { mode: "split", categoryId: Number(cid) });
    return Response.json(toJobView(job), { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
