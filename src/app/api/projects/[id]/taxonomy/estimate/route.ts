import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { LlmError } from "@/server/llm/types";
import { getProject } from "@/server/projects";
import { estimateDiscovery } from "@/server/taxonomy/service";

export const dynamic = "force-dynamic";

/** Cost preview shown before discovery runs (PRD D5). */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    getProject(id);
    return Response.json(estimateDiscovery(getDb(), id));
  } catch (err) {
    if (err instanceof LlmError) return Response.json({ error: { code: err.kind, message: err.message } }, { status: 400 });
    return errorResponse(err);
  }
}
