import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { getProject } from "@/server/projects";
import { validationCsv } from "@/server/validation/service";

export const dynamic = "force-dynamic";

export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    getProject(id);
    const kind = new URL(request.url).searchParams.get("kind") === "bot" ? "bot" : "category";
    return new Response(validationCsv(getDb(), id, kind), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="validation-${kind}.csv"` } });
  } catch (err) {
    return errorResponse(err);
  }
}
