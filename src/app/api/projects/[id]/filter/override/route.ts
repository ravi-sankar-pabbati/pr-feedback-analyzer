import { z } from "zod";
import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { setOverride } from "@/server/filter/service";
import { getProject } from "@/server/projects";

export const dynamic = "force-dynamic";

const body = z.object({ commentId: z.number().int().positive(), include: z.boolean().nullable() });

/** include: true = keep despite the rules, false = drop, null = follow the rules again. */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    getProject(id);
    const { commentId, include } = body.parse(await request.json());
    setOverride(getDb(), id, commentId, include);
    return new Response(null, { status: 204 });
  } catch (err) {
    return errorResponse(err);
  }
}
