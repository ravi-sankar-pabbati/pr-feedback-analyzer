import { z } from "zod";
import { startClusterJob } from "@/server/cluster/service";
import { getDb } from "@/server/db";
import { ApiError, errorResponse } from "@/server/errors";
import { toJobView } from "@/server/jobs/view";
import { LlmError } from "@/server/llm/types";

export const dynamic = "force-dynamic";

const body = z.object({
  confirm: z.literal(true),
  threshold: z.number().optional(),
  minSize: z.number().optional(),
  minPrs: z.number().optional(),
});

/** Start grouping. The client must confirm the cost estimate it was shown. */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const parsed = body.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) throw new ApiError("confirmation_required", "Confirm the cost estimate before starting.", 400);
    const { confirm: _confirm, ...params } = parsed.data;
    void _confirm;
    const job = startClusterJob(getDb(), Number((await ctx.params).id), params);
    return Response.json(toJobView(job), { status: 201 });
  } catch (err) {
    if (err instanceof LlmError) return Response.json({ error: { code: err.kind, message: err.message } }, { status: 400 });
    return errorResponse(err);
  }
}
