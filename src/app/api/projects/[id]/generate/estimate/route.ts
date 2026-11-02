import { estimateGeneration, type ArtifactRef } from "@/server/artifacts/service";
import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { LlmError } from "@/server/llm/types";
import { getProject } from "@/server/projects";

export const dynamic = "force-dynamic";

/** Cost preview before generating (PRD D5). `?kind=&slug=` limits it to one file. */
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    getProject(id);
    const q = new URL(request.url).searchParams;
    const kind = q.get("kind");
    const slug = q.get("slug");
    const only: ArtifactRef | null = (kind === "skill" || kind === "checklist" || kind === "report") && slug ? { kind, slug } : null;
    return Response.json(estimateGeneration(getDb(), id, { only, overwriteEdited: q.get("overwriteEdited") === "true" }));
  } catch (err) {
    if (err instanceof LlmError) return Response.json({ error: { code: err.kind, message: err.message } }, { status: 400 });
    return errorResponse(err);
  }
}
