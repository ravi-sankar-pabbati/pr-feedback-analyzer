import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { parseFilters } from "@/server/metrics/filters";
import { velocity } from "@/server/metrics/queries";
import { getProject } from "@/server/projects";

export const dynamic = "force-dynamic";

export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    getProject(id);
    return Response.json(velocity(getDb(), parseFilters(id, new URL(request.url).searchParams)));
  } catch (err) {
    return errorResponse(err);
  }
}
