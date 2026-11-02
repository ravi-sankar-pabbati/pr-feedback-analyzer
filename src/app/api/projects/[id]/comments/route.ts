import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { EXPLORER_SORT, assignableCategories, correctionStats, listComments, parseExplorerFilters, type ExplorerSortKey } from "@/server/explorer/service";
import { getProject } from "@/server/projects";

export const dynamic = "force-dynamic";

export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    getProject(id);
    const params = new URL(request.url).searchParams;
    const sort = params.get("sort");
    const db = getDb();
    return Response.json({
      ...listComments(db, parseExplorerFilters(id, params), {
        sort: sort && sort in EXPLORER_SORT ? (sort as ExplorerSortKey) : undefined,
        dir: params.get("dir") === "asc" ? "asc" : "desc",
        page: Number(params.get("page")) || 1,
        pageSize: Number(params.get("pageSize")) || 25,
      }),
      categories: assignableCategories(db, id),
      corrections: correctionStats(db, id),
    });
  } catch (err) {
    return errorResponse(err);
  }
}
