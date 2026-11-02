import { z } from "zod";
import { getDb } from "@/server/db";
import { ApiError, errorResponse } from "@/server/errors";
import { toJobView } from "@/server/jobs/view";
import { LlmError } from "@/server/llm/types";
import { startTaxonomyJob } from "@/server/taxonomy/service";

export const dynamic = "force-dynamic";

/** Start (or restart) category discovery. The client must confirm the cost estimate it was shown. */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const parsed = z.object({ confirm: z.literal(true) }).safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) throw new ApiError("confirmation_required", "Confirm the cost estimate before starting.", 400);
    const job = startTaxonomyJob(getDb(), Number((await ctx.params).id), { mode: "discover" });
    return Response.json(toJobView(job), { status: 201 });
  } catch (err) {
    if (err instanceof LlmError) return Response.json({ error: { code: err.kind, message: err.message } }, { status: 400 });
    return errorResponse(err);
  }
}
