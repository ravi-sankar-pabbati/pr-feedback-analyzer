import { errorResponse } from "@/server/errors";
import { startFilter } from "@/server/filter/service";
import { toJobView } from "@/server/jobs/view";

export const dynamic = "force-dynamic";

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    return Response.json(toJobView(startFilter(Number((await ctx.params).id))), { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
