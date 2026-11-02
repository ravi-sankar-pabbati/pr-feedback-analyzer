import { z } from "zod";
import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { deleteCategory, updateCategory } from "@/server/taxonomy/service";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string; cid: string }> };
const patch = z.object({ name: z.string().max(60).optional(), description: z.string().max(300).nullish() });

export async function PATCH(request: Request, ctx: Ctx) {
  try {
    const { id, cid } = await ctx.params;
    updateCategory(getDb(), Number(id), Number(cid), patch.parse(await request.json()));
    return new Response(null, { status: 204 });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(_req: Request, ctx: Ctx) {
  try {
    const { id, cid } = await ctx.params;
    deleteCategory(getDb(), Number(id), Number(cid));
    return new Response(null, { status: 204 });
  } catch (err) {
    return errorResponse(err);
  }
}
