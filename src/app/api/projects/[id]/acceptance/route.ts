import { z } from "zod";
import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { getProject } from "@/server/projects";
import { acceptanceReport, recordCriterion } from "@/server/validation/acceptance";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    getProject(id);
    return Response.json(acceptanceReport(getDb(), id));
  } catch (err) {
    return errorResponse(err);
  }
}

const body = z.object({ id: z.string(), status: z.enum(["pass", "fail", "pending"]), note: z.string().max(2000) });

/** Record a person's verdict and note for one criterion. */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    getProject(id);
    const b = body.parse(await request.json());
    recordCriterion(getDb(), id, b.id, b.status, b.note);
    return Response.json(acceptanceReport(getDb(), id));
  } catch (err) {
    return errorResponse(err);
  }
}
