import { estimateClassification } from "@/server/classify/service";
import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { LlmError } from "@/server/llm/types";
import { getProject } from "@/server/projects";

export const dynamic = "force-dynamic";

/** Cost preview shown before classification runs (PRD D5). Optional `?maxComments=` limits the scope. */
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    getProject(id);
    const max = Number(new URL(request.url).searchParams.get("maxComments"));
    return Response.json(estimateClassification(getDb(), id, { maxComments: Number.isInteger(max) && max > 0 ? max : null }));
  } catch (err) {
    if (err instanceof LlmError) return Response.json({ error: { code: err.kind, message: err.message } }, { status: 400 });
    return errorResponse(err);
  }
}
