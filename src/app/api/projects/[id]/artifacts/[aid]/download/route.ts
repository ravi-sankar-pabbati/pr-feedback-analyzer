import { downloadName, getArtifact } from "@/server/artifacts/service";
import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { getProject } from "@/server/projects";

export const dynamic = "force-dynamic";

/** The stored Markdown, exactly as saved. */
export async function GET(_request: Request, ctx: { params: Promise<{ id: string; aid: string }> }) {
  try {
    const { id: rawId, aid } = await ctx.params;
    const id = Number(rawId);
    getProject(id);
    const file = getArtifact(getDb(), id, Number(aid));
    return new Response(file.content, {
      headers: { "content-type": "text/markdown; charset=utf-8", "content-disposition": `attachment; filename="${downloadName(file)}"` },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
