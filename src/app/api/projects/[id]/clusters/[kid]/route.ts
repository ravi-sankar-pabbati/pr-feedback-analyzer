import { getCluster } from "@/server/cluster/queries";
import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { getProject } from "@/server/projects";

export const dynamic = "force-dynamic";

/** One group with examples and breakdowns. Per-person reporting is opt-in: pass `?authors=true`. */
export async function GET(request: Request, ctx: { params: Promise<{ id: string; kid: string }> }) {
  try {
    const { id: rawId, kid } = await ctx.params;
    const id = Number(rawId);
    getProject(id);
    const q = new URL(request.url).searchParams;
    return Response.json(getCluster(getDb(), id, Number(kid), { depth: Number(q.get("depth")) || undefined, includeAuthors: q.get("authors") === "true" }));
  } catch (err) {
    return errorResponse(err);
  }
}
