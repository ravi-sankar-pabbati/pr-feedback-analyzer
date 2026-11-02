import { z } from "zod";
import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { getProject } from "@/server/projects";
import { submitLabel, undoLabel } from "@/server/validation/service";

export const dynamic = "force-dynamic";

const body = z.object({ sampleId: z.number().int().positive(), value: z.string().nullable().optional(), undo: z.boolean().optional() });

/** Record the person's answer (`value: null` skips the item) or take one back (`undo: true`). */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    getProject(id);
    const { sampleId, value, undo } = body.parse(await request.json());
    if (undo) undoLabel(getDb(), id, sampleId);
    else submitLabel(getDb(), id, sampleId, value ?? null);
    return new Response(null, { status: 204 });
  } catch (err) {
    return errorResponse(err);
  }
}
