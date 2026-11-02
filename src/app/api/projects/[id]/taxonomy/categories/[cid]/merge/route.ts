import { z } from "zod";
import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { mergeCategories } from "@/server/taxonomy/service";

export const dynamic = "force-dynamic";

export async function POST(request: Request, ctx: { params: Promise<{ id: string; cid: string }> }) {
  try {
    const { id, cid } = await ctx.params;
    const { targetId } = z.object({ targetId: z.number().int().positive() }).parse(await request.json());
    mergeCategories(getDb(), Number(id), Number(cid), targetId);
    return new Response(null, { status: 204 });
  } catch (err) {
    return errorResponse(err);
  }
}
