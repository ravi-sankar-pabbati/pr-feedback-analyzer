import { errorResponse } from "@/server/errors";
import { getPublicSettings, updateSettings } from "@/server/settings";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json(getPublicSettings());
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PUT(request: Request) {
  try {
    updateSettings(await request.json());
    return Response.json(getPublicSettings());
  } catch (err) {
    return errorResponse(err);
  }
}
