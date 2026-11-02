import { z } from "zod";
import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { getProject } from "@/server/projects";
import { assignableCategories } from "@/server/explorer/service";
import { nextItem, progress, results, startSample, type ValidationKind } from "@/server/validation/service";

export const dynamic = "force-dynamic";

const kindOf = (v: string | null): ValidationKind => (v === "bot" ? "bot" : "category");

/** Current sample for a check: progress, the next item to label (blind: no system answer), and results so far. */
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    getProject(id);
    const kind = kindOf(new URL(request.url).searchParams.get("kind"));
    const db = getDb();
    return Response.json({ kind, progress: progress(db, id, kind), next: nextItem(db, id, kind), results: results(db, id, kind), categories: assignableCategories(db, id) });
  } catch (err) {
    return errorResponse(err);
  }
}

const body = z.object({ kind: z.enum(["category", "bot"]), size: z.number().int().min(5).max(500).optional() });

/** Draw a fresh random sample. */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    getProject(id);
    const { kind, size } = body.parse(await request.json());
    return Response.json(startSample(getDb(), id, kind, size), { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
