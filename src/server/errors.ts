import { ZodError } from "zod";

/** Error with a stable code and a message safe to show to the user (PRD D15). */
export class ApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface ApiErrorBody {
  error: { code: string; message: string };
}

export function errorResponse(err: unknown): Response {
  if (err instanceof ApiError) {
    return Response.json({ error: { code: err.code, message: err.message } } satisfies ApiErrorBody, {
      status: err.status,
    });
  }
  if (err instanceof ZodError) {
    const message = err.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
    return Response.json({ error: { code: "invalid_input", message } } satisfies ApiErrorBody, { status: 400 });
  }
  return Response.json(
    { error: { code: "internal_error", message: "Something went wrong on the server." } } satisfies ApiErrorBody,
    { status: 500 },
  );
}
