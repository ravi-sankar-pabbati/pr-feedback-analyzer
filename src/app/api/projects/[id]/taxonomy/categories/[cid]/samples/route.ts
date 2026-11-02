import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { listCategorySamples } from "@/server/taxonomy/service";

export const dynamic = "force-dynamic";

export async function GET(request: Request, ctx: { params: Promise<{ id: string; cid: string }> }) {
  try {
    const { id, cid } = await ctx.params;
    const p = new URL(request.url).searchParams;
    return Response.json(listCategorySamples(getDb(), Number(id), Number(cid), { page: Number(p.get("page")) || 1, pageSize: Number(p.get("pageSize")) || 10 }));
  } catch (err) {
    return errorResponse(err);
  }
}
