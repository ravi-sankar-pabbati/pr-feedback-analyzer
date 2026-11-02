import { z } from "zod";
import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { correctionStats, setManualLabels } from "@/server/explorer/service";
import { getProject } from "@/server/projects";

export const dynamic = "force-dynamic";

const body = z.object({
  commentIds: z.array(z.number().int().positive()).min(1),
  /** The corrected category, or null to clear the correction and go back to the model's label. */
  category: z.string().min(1).nullable(),
});

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    getProject(id);
    const { commentIds, category } = body.parse(await request.json());
    const db = getDb();
    const changed = setManualLabels(db, id, commentIds, category);
    return Response.json({ changed, corrections: correctionStats(db, id) });
  } catch (err) {
    return errorResponse(err);
  }
}
