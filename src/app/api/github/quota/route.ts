import { errorResponse } from "@/server/errors";
import { makeGithubClient } from "@/server/projects";

export const dynamic = "force-dynamic";

/** Current GitHub core quota (free call that does not consume requests). */
export async function GET() {
  try {
    const client = makeGithubClient();
    const q = await client.fetchQuota();
    return Response.json({
      limit: q.limit,
      remaining: q.remaining,
      resetAt: q.resetAt?.toISOString() ?? null,
      authenticated: client.authenticated,
    });
  } catch (err) {
    return errorResponse(err);
  }
}
