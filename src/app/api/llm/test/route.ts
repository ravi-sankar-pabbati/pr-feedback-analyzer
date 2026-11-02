import { errorResponse } from "@/server/errors";
import { testConnection } from "@/server/llm/connection-test";
import { LlmError } from "@/server/llm/types";

export const dynamic = "force-dynamic";

/** Settings > LLM > Test connection. Always answers 200 with per-model results unless the key itself is missing. */
export async function POST() {
  try {
    return Response.json(await testConnection());
  } catch (err) {
    if (err instanceof LlmError) {
      return Response.json({ error: { code: err.kind, message: err.message } }, { status: err.kind === "not_configured" ? 400 : 502 });
    }
    return errorResponse(err);
  }
}
