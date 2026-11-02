import { z } from "zod";
import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { getProject } from "@/server/projects";
import { clearRating, rateSkill, ratingSummary } from "@/server/validation/service";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    getProject(id);
    return Response.json(ratingSummary(getDb(), id));
  } catch (err) {
    return errorResponse(err);
  }
}

const body = z.object({ slug: z.string().min(1), reviewer: z.string(), rating: z.enum(["usable", "minor_edits", "unusable"]), notes: z.string().max(1000).nullish() });

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    getProject(id);
    const b = body.parse(await request.json());
    rateSkill(getDb(), id, b.slug, b.reviewer, b.rating, b.notes);
    return Response.json(ratingSummary(getDb(), id));
  } catch (err) {
    return errorResponse(err);
  }
}

const del = z.object({ slug: z.string().min(1), reviewer: z.string().min(1) });

export async function DELETE(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    getProject(id);
    const b = del.parse(await request.json());
    clearRating(getDb(), id, b.slug, b.reviewer);
    return Response.json(ratingSummary(getDb(), id));
  } catch (err) {
    return errorResponse(err);
  }
}
