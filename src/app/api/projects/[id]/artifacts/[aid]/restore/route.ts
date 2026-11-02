import { restoreVersion } from "@/server/artifacts/service";
import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { getProject } from "@/server/projects";

export const dynamic = "force-dynamic";

/** Make this (older) version the current one again, as a new version. */
export async function POST(_request: Request, ctx: { params: Promise<{ id: string; aid: string }> }) {
  try {
    const { id: rawId, aid } = await ctx.params;
    const id = Number(rawId);
    getProject(id);
    return Response.json({ file: restoreVersion(getDb(), id, Number(aid)) });
  } catch (err) {
    return errorResponse(err);
  }
}
