import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { parseFilters } from "@/server/metrics/filters";
import { PR_SORT_COLUMNS, prTable, type PrSortKey } from "@/server/metrics/queries";
import { getProject } from "@/server/projects";

export const dynamic = "force-dynamic";

export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    const project = getProject(id);
    const params = new URL(request.url).searchParams;
    const sort = params.get("sort");
    return Response.json(
      prTable(
        getDb(),
        parseFilters(id, params),
        {
          sort: sort && sort in PR_SORT_COLUMNS ? (sort as PrSortKey) : undefined,
          dir: params.get("dir") === "asc" ? "asc" : "desc",
          page: Number(params.get("page")) || 1,
          pageSize: Number(params.get("pageSize")) || 25,
        },
        project.repoUrl,
      ),
    );
  } catch (err) {
    return errorResponse(err);
  }
}
