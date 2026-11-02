import { errorResponse } from "@/server/errors";
import { RateLimitedError } from "@/server/github/client";
import { estimateForProject, importRequestSchema } from "@/server/projects";

export const dynamic = "force-dynamic";

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const body = importRequestSchema.parse(await request.json().catch(() => ({})));
    return Response.json(await estimateForProject(Number((await ctx.params).id), body));
  } catch (err) {
    if (err instanceof RateLimitedError) {
      return Response.json(
        { error: { code: "rate_limited", message: err.message, resetAt: err.resetAt.toISOString() } },
        { status: 429 },
      );
    }
    return errorResponse(err);
  }
}
