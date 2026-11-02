import { z } from "zod";
import { errorResponse } from "@/server/errors";
import { createProject, listProjects } from "@/server/projects";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json({ projects: listProjects() });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const { url } = z.object({ url: z.string().min(1) }).parse(await request.json());
    return Response.json(await createProject(url), { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
