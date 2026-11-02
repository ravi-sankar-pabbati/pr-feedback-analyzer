import { spotCheckCsv } from "@/server/classify/service";
import { getDb } from "@/server/db";
import { errorResponse } from "@/server/errors";
import { getProject } from "@/server/projects";

export const dynamic = "force-dynamic";

/** CSV for manually validating labels: `?count=100&mode=random|low-confidence`. */
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = Number((await ctx.params).id);
    const project = getProject(id);
    const p = new URL(request.url).searchParams;
    const mode = p.get("mode") === "low-confidence" ? "low-confidence" : "random";
    const csv = spotCheckCsv(getDb(), id, { count: Number(p.get("count")) || 100, mode });
    const name = `${project.owner}-${project.name}-spot-check-${mode}.csv`;
    return new Response("﻿" + csv, {
      headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"` },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
