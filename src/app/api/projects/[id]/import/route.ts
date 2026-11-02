import { errorResponse } from "@/server/errors";
import { toJobView } from "@/server/jobs/view";
import { importRequestSchema, startImport } from "@/server/projects";

export const dynamic = "force-dynamic";

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const body = importRequestSchema.parse(await request.json().catch(() => ({})));
    const job = startImport(Number((await ctx.params).id), body);
    return Response.json(toJobView(job), { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
