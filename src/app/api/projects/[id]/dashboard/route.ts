import { errorResponse } from "@/server/errors";
import { parseFilters } from "@/server/metrics/filters";
import { dashboard } from "@/server/metrics/queries";
import { getProject } from "@/server/projects";

export const dynamic = "force-dynamic";

export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    getProject(id); // 404 for unknown projects
    return Response.json(dashboard(parseFilters(id, new URL(request.url).searchParams)));
  } catch (err) {
    return errorResponse(err);
  }
}
