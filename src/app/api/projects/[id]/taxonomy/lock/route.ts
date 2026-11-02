import { z } from "zod";
import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { setLocked } from "@/server/taxonomy/service";

export const dynamic = "force-dynamic";

/** Lock the taxonomy before classification, or unlock it (existing labels will become stale). */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { locked } = z.object({ locked: z.boolean() }).parse(await request.json());
    setLocked(getDb(), Number((await ctx.params).id), locked);
    return new Response(null, { status: 204 });
  } catch (err) {
    return errorResponse(err);
  }
}
