import { buildZip } from "@/server/artifacts/service";
import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { getProject } from "@/server/projects";

export const dynamic = "force-dynamic";

/** Everything in one ZIP: skills/<name>/SKILL.md, CHECKLIST.md, REPORT.md and CSV tables. */
export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    const project = getProject(id);
    const zip = buildZip(getDb(), id);
    const name = `${project.owner ?? "project"}-${project.name ?? id}-review-artifacts.zip`.replace(/[^\w.-]+/g, "-");
    return new Response(Buffer.from(zip), { headers: { "content-type": "application/zip", "content-disposition": `attachment; filename="${name}"` } });
  } catch (err) {
    return errorResponse(err);
  }
}
