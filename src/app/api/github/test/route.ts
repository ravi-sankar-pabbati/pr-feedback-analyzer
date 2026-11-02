import { z } from "zod";
import { errorResponse } from "@/server/errors";
import { testGithubToken } from "@/server/projects";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const { token } = z.object({ token: z.string().nullish() }).parse(await request.json().catch(() => ({})));
    return Response.json(await testGithubToken(token));
  } catch (err) {
    return errorResponse(err);
  }
}
