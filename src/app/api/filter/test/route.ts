import { z } from "zod";
import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { testFilter } from "@/server/filter/service";

export const dynamic = "force-dynamic";

const body = z.object({
  login: z.string().nullish(),
  authorType: z.enum(["User", "Bot"]).nullish(),
  type: z.enum(["issue", "review_comment", "review"]).optional(),
  body: z.string().max(20000).optional(),
  isPrAuthor: z.boolean().optional(),
  custom: z.array(z.object({ id: z.string(), label: z.string(), pattern: z.string(), enabled: z.boolean() })).optional(),
  disabledBuiltins: z.array(z.string()).optional(),
});

/** Run one hypothetical comment through the bot and noise rules (Settings "Try it"). */
export async function POST(request: Request) {
  try {
    return Response.json(testFilter(getDb(), body.parse(await request.json())));
  } catch (err) {
    return errorResponse(err);
  }
}
