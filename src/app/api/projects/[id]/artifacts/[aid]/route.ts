import { z } from "zod";
import { getArtifact, listVersions, saveEdit } from "@/server/artifacts/service";
import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { getProject } from "@/server/projects";

export const dynamic = "force-dynamic";

/** One file with its version history. */
export async function GET(_request: Request, ctx: { params: Promise<{ id: string; aid: string }> }) {
  try {
    const { id: rawId, aid } = await ctx.params;
    const id = Number(rawId);
    getProject(id);
    const db = getDb();
    const file = getArtifact(db, id, Number(aid));
    return Response.json({ file, versions: listVersions(db, id, file).map(({ content, ...v }) => ({ ...v, chars: content.length })) });
  } catch (err) {
    return errorResponse(err);
  }
}

const body = z.object({ content: z.string(), baseVersion: z.number().int().positive() });

/** Save an edit as a new version. Refused with 409 if a newer version appeared since `baseVersion`. */
export async function PUT(request: Request, ctx: { params: Promise<{ id: string; aid: string }> }) {
  try {
    const { id: rawId, aid } = await ctx.params;
    const id = Number(rawId);
    getProject(id);
    const { content, baseVersion } = body.parse(await request.json());
    return Response.json({ file: saveEdit(getDb(), id, Number(aid), content, baseVersion) });
  } catch (err) {
    return errorResponse(err);
  }
}
