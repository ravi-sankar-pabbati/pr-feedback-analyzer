import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { assignableCategories, getCommentDetail } from "@/server/explorer/service";
import { getProject } from "@/server/projects";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, ctx: { params: Promise<{ id: string; cid: string }> }) {
  try {
    const { id: rawId, cid } = await ctx.params;
    const id = Number(rawId);
    getProject(id);
    const db = getDb();
    return Response.json({ comment: getCommentDetail(db, id, Number(cid)), categories: assignableCategories(db, id) });
  } catch (err) {
    return errorResponse(err);
  }
}
