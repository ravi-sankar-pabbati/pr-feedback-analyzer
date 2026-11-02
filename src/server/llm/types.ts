import type { z } from "zod";

export interface LlmUsage {
  inputTokens: number;
  /** Output tokens including hidden "thinking" tokens (billed as output). */
  outputTokens: number;
  thinkingTokens: number;
}

export interface JsonRequest<T> {
  model: string;
  system?: string;
  prompt: string;
  /** Output is requested as JSON, validated against this schema, and retried once with a repair prompt if invalid. */
  schema: z.ZodType<T>;
  /** Must leave room for thinking tokens on 2.5-class models. */
  maxOutputTokens?: number;
  temperature?: number;
  /** 0 turns thinking off where the model allows it (Flash); Pro always thinks. */
  thinkingBudget?: number;
}

export interface JsonResult<T> {
  data: T;
  usage: LlmUsage;
  model: string;
  /** 1 normally, 2 if the first reply failed validation and was repaired. */
  attempts: number;
}

export interface EmbedRequest {
  model: string;
  texts: string[];
  taskType?: "CLUSTERING" | "SEMANTIC_SIMILARITY" | "RETRIEVAL_DOCUMENT" | "CLASSIFICATION";
  dimensions?: number;
}

export interface EmbedResult {
  vectors: number[][];
  usage: { inputTokens: number };
}

export interface LlmProvider {
  completeJson<T>(req: JsonRequest<T>): Promise<JsonResult<T>>;
  embed(req: EmbedRequest): Promise<EmbedResult>;
}

export type LlmErrorKind =
  | "not_configured"
  | "auth"
  | "permission"
  | "api_disabled"
  | "model_not_found"
  | "quota"
  | "invalid_request"
  | "safety"
  | "truncated"
  | "invalid_output"
  | "network"
  | "server";

/** An LLM failure with a stable kind and a message that tells the user what to do. */
export class LlmError extends Error {
  constructor(
    public readonly kind: LlmErrorKind,
    message: string,
    public readonly retryable = false,
  ) {
    super(message);
    this.name = "LlmError";
  }
}
