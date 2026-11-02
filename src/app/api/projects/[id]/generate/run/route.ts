import { z } from "zod";
import { startGenerateJob } from "@/server/artifacts/service";
import { getDb } from "@/server/db";
import { ApiError, errorResponse } from "@/server/errors";
import { toJobView } from "@/server/jobs/view";
import { LlmError } from "@/server/llm/types";

export const dynamic = "force-dynamic";

const body = z.object({
  confirm: z.literal(true),
  only: z.object({ kind: z.enum(["skill", "checklist", "report"]), slug: z.string().min(1) }).nullish(),
  overwriteEdited: z.boolean().optional(),
});

/** Start generating. The client must confirm the cost estimate it was shown. */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const parsed = body.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) throw new ApiError("confirmation_required", "Confirm the cost estimate before starting.", 400);
    const job = startGenerateJob(getDb(), Number((await ctx.params).id), { only: parsed.data.only ?? null, overwriteEdited: parsed.data.overwriteEdited });
    return Response.json(toJobView(job), { status: 201 });
  } catch (err) {
    if (err instanceof LlmError) return Response.json({ error: { code: err.kind, message: err.message } }, { status: 400 });
    return errorResponse(err);
  }
}
