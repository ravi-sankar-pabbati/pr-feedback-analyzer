import { estimateClustering } from "@/server/cluster/service";
import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { LlmError } from "@/server/llm/types";
import { getProject } from "@/server/projects";

export const dynamic = "force-dynamic";

const num = (v: string | null) => (v === null || v === "" || !Number.isFinite(Number(v)) ? undefined : Number(v));

/** Cost preview before grouping (PRD D5). Parameters come from the query string. */
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    getProject(id);
    const q = new URL(request.url).searchParams;
    return Response.json(estimateClustering(getDb(), id, { threshold: num(q.get("threshold")), minSize: num(q.get("minSize")), minPrs: num(q.get("minPrs")) }));
  } catch (err) {
    if (err instanceof LlmError) return Response.json({ error: { code: err.kind, message: err.message } }, { status: 400 });
    return errorResponse(err);
  }
}
