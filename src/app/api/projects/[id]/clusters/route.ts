import { CLUSTER_SORTS, listClusters } from "@/server/cluster/queries";
import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { getProject } from "@/server/projects";

export const dynamic = "force-dynamic";

export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    getProject(id);
    const q = new URL(request.url).searchParams;
    const sort = q.get("sort");
    return Response.json({
      clusters: listClusters(getDb(), id, {
        category: q.get("category") || null,
        sort: sort && sort in CLUSTER_SORTS ? (sort as keyof typeof CLUSTER_SORTS) : undefined,
        depth: Number(q.get("depth")) || undefined,
      }),
    });
  } catch (err) {
    return errorResponse(err);
  }
}
