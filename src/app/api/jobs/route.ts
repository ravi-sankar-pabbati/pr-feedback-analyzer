import { z } from "zod";
import { errorResponse } from "@/server/errors";
import { createJob, listJobs } from "@/server/jobs/repo";
import { toJobView } from "@/server/jobs/view";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  type: z.enum(["extract", "filter", "taxonomy", "classify", "cluster", "generate", "demo"]),
  projectId: z.number().int().positive().nullable().optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
});

export async function GET(request: Request) {
  try {
    const projectId = new URL(request.url).searchParams.get("projectId");
    const jobs = listJobs({ projectId: projectId ? Number(projectId) : undefined });
    return Response.json({ jobs: jobs.map(toJobView) });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const input = createSchema.parse(await request.json());
    return Response.json(toJobView(createJob(input)), { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
