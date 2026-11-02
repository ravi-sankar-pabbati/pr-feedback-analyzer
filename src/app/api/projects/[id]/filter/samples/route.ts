import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { listExcluded } from "@/server/filter/service";
import { getProject } from "@/server/projects";

export const dynamic = "force-dynamic";

export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    getProject(id);
    const p = new URL(request.url).searchParams;
    return Response.json(
      listExcluded(getDb(), id, {
        view: p.get("view") === "overridden" ? "overridden" : "excluded",
        ruleId: p.get("rule") || null,
        page: Number(p.get("page")) || 1,
        pageSize: Number(p.get("pageSize")) || 20,
      }),
    );
  } catch (err) {
    return errorResponse(err);
  }
}
