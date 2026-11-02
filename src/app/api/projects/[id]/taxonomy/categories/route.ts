import { z } from "zod";
import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { addCategory } from "@/server/taxonomy/service";

export const dynamic = "force-dynamic";

const body = z.object({ name: z.string().min(1).max(60), description: z.string().max(300).nullish() });

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const input = body.parse(await request.json());
    return Response.json(addCategory(getDb(), Number((await ctx.params).id), input), { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
