import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { filterOptions } from "@/server/metrics/queries";
import { getProject } from "@/server/projects";

export const dynamic = "force-dynamic";

/** Values for the Dashboard/Velocity filter dropdowns. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    getProject(id);
    return Response.json(filterOptions(getDb(), id));
  } catch (err) {
    return errorResponse(err);
  }
}
