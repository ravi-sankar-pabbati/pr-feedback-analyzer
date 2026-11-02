import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { getProject } from "@/server/projects";
import { acceptanceMarkdown } from "@/server/validation/acceptance";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    const p = getProject(id);
    return new Response(acceptanceMarkdown(getDb(), id, p.owner && p.name ? `${p.owner}/${p.name}` : p.repoUrl), {
      headers: { "content-type": "text/markdown; charset=utf-8", "content-disposition": 'attachment; filename="ACCEPTANCE.md"' },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
