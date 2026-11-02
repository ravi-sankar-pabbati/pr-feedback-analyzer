import { z } from "zod";
import { errorResponse } from "@/server/errors";
import { controlJob } from "@/server/jobs/repo";
import { toJobView } from "@/server/jobs/view";

export const dynamic = "force-dynamic";

const bodySchema = z.object({ action: z.enum(["pause", "resume", "cancel", "retry"]) });

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { action } = bodySchema.parse(await request.json());
    const job = controlJob(Number((await ctx.params).id), action);
    return Response.json(toJobView(job));
  } catch (err) {
    return errorResponse(err);
  }
}
