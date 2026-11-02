import { jobEventStream } from "@/server/jobs/sse";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  return jobEventStream(request, Number((await ctx.params).id));
}
