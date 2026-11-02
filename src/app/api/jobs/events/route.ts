import { projectJobsStream } from "@/server/jobs/sse";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const projectId = new URL(request.url).searchParams.get("projectId");
  return projectJobsStream(request, projectId ? Number(projectId) : undefined);
}
