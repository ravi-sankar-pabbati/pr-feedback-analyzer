import { listArtifacts } from "@/server/artifacts/service";
import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { getProject } from "@/server/projects";

export const dynamic = "force-dynamic";

/** Current version of every generated file, with content. */
export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    getProject(id);
    return Response.json({ files: listArtifacts(getDb(), id) });
  } catch (err) {
    return errorResponse(err);
  }
}
