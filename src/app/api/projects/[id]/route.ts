import { errorResponse } from "@/server/errors";
import { deleteProject, getProjectOverview } from "@/server/projects";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, ctx: Ctx) {
  try {
    return Response.json(getProjectOverview(Number((await ctx.params).id)));
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(_req: Request, ctx: Ctx) {
  try {
    deleteProject(Number((await ctx.params).id));
    return new Response(null, { status: 204 });
  } catch (err) {
    return errorResponse(err);
  }
}
