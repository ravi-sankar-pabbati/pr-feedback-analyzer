import { GoogleAuth } from "google-auth-library";
import type { z } from "zod";
import { toVertexSchema } from "./json-schema";
import {
  LlmError,
  type EmbedRequest,
  type EmbedResult,
  type JsonRequest,
  type JsonResult,
  type LlmProvider,
  type LlmUsage,
} from "./types";

export interface ServiceAccount {
  client_email: string;
  private_key: string;
  project_id?: string;
}

export interface VertexOptions {
  projectId: string;
  location: string;
  credentials: ServiceAccount;
  /** Injected in tests. */
  fetchImpl?: typeof fetch;
  getAccessToken?: () => Promise<string>;
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
  timeoutMs?: number;
}

interface GenerateResponse {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
}

interface VertexErrorBody {
  error?: { code?: number; status?: string; message?: string; details?: { reason?: string }[] };
}

const DEFAULT_MAX_OUTPUT = 16384;

/** Gemini on Vertex AI over REST (service-account auth). Structured output, retries, repair pass, embeddings. */
export class VertexProvider implements LlmProvider {
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly maxRetries: number;
  private readonly timeoutMs: number;
  private readonly getToken: () => Promise<string>;

  constructor(private readonly o: VertexOptions) {
    this.fetchImpl = o.fetchImpl ?? fetch;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.maxRetries = o.maxRetries ?? 4;
    this.timeoutMs = o.timeoutMs ?? 240_000;
    if (o.getAccessToken) {
      this.getToken = o.getAccessToken;
    } else {
      const auth = new GoogleAuth({ credentials: o.credentials, scopes: ["https://www.googleapis.com/auth/cloud-platform"] });
      this.getToken = async () => {
        const token = (await (await auth.getClient()).getAccessToken()).token;
        if (!token) throw new LlmError("auth", "Google rejected the service-account key (no access token was issued).");
        return token;
      };
    }
  }

  private url(model: string, method: "generateContent" | "predict"): string {
    const { projectId, location } = this.o;
    const host = location === "global" ? "aiplatform.googleapis.com" : `${location}-aiplatform.googleapis.com`;
    return `https://${host}/v1/projects/${projectId}/locations/${location}/publishers/google/models/${model}:${method}`;
  }

  /** POST with retries on 429/5xx and transient network errors; classifies everything else. */
  private async post<T>(url: string, body: unknown, model: string): Promise<T> {
    let lastError: LlmError | null = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      let res: Response;
      try {
        const token = await this.getToken();
        res = await this.fetchImpl(url, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (err) {
        if (err instanceof LlmError) throw err;
        lastError = networkError(err);
        if (attempt < this.maxRetries) {
          await this.sleep(backoff(attempt));
          continue;
        }
        throw lastError;
      }
      if (res.ok) return (await res.json()) as T;

      const parsed = (await res.json().catch(() => ({}))) as VertexErrorBody;
      lastError = classify(res.status, parsed, model, this.o);
      if (lastError.retryable && attempt < this.maxRetries) {
        const retryAfter = Number(res.headers.get("retry-after"));
        await this.sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : backoff(attempt));
        continue;
      }
      throw lastError;
    }
    throw lastError ?? new LlmError("server", "The LLM request failed.");
  }

  async completeJson<T>(req: JsonRequest<T>): Promise<JsonResult<T>> {
    const contents: { role: "user" | "model"; parts: { text: string }[] }[] = [{ role: "user", parts: [{ text: req.prompt }] }];
    const usage: LlmUsage = { inputTokens: 0, outputTokens: 0, thinkingTokens: 0 };
    let withSchema = true;
    let lastProblem = "";

    for (let attempt = 1; attempt <= 2; attempt++) {
      const generationConfig: Record<string, unknown> = {
        responseMimeType: "application/json",
        maxOutputTokens: req.maxOutputTokens ?? DEFAULT_MAX_OUTPUT,
        temperature: req.temperature ?? 0.2,
      };
      if (withSchema) generationConfig.responseSchema = toVertexSchema(req.schema);
      if (req.thinkingBudget !== undefined) generationConfig.thinkingConfig = { thinkingBudget: req.thinkingBudget };

      const body = {
        contents,
        ...(req.system ? { systemInstruction: { role: "system", parts: [{ text: req.system }] } } : {}),
        generationConfig,
      };

      let json: GenerateResponse;
      try {
        json = await this.post<GenerateResponse>(this.url(req.model, "generateContent"), body, req.model);
      } catch (err) {
        // Some schemas use features Vertex rejects; fall back to prompt-only JSON once.
        if (err instanceof LlmError && err.kind === "invalid_request" && withSchema && /schema/i.test(err.message)) {
          withSchema = false;
          attempt--;
          continue;
        }
        throw err;
      }

      const u = json.usageMetadata ?? {};
      const thinking = u.thoughtsTokenCount ?? 0;
      usage.inputTokens += u.promptTokenCount ?? 0;
      usage.outputTokens += (u.candidatesTokenCount ?? 0) + thinking;
      usage.thinkingTokens += thinking;

      const candidate = json.candidates?.[0];
      if (!candidate) {
        throw new LlmError("safety", `The model returned no answer${json.promptFeedback?.blockReason ? ` (blocked: ${json.promptFeedback.blockReason})` : ""}.`);
      }
      if (candidate.finishReason === "MAX_TOKENS") {
        throw new LlmError("truncated", "The model ran out of output tokens (thinking uses part of the budget). Try a smaller sample or raise the limit.");
      }
      const text = (candidate.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? "").join("").trim();

      const checked = parseAndValidate(text, req.schema);
      if (checked.ok) return { data: checked.data, usage, model: req.model, attempts: attempt };

      lastProblem = checked.problem;
      // One repair attempt: show the model its own reply and what was wrong with it.
      contents.push({ role: "model", parts: [{ text }] });
      contents.push({ role: "user", parts: [{ text: `That reply was not valid: ${checked.problem}\nReturn only the corrected JSON.` }] });
    }
    throw new LlmError("invalid_output", `The model's reply didn't match the expected format after a repair attempt (${lastProblem}).`);
  }

  async embed(req: EmbedRequest): Promise<EmbedResult> {
    const vectors: number[][] = [];
    let tokens = 0;
    // Vertex limits the number of instances per request; gemini-embedding-001 allows one input per call.
    const single = req.model.startsWith("gemini-embedding");
    const batch = single ? 1 : 20;
    for (let i = 0; i < req.texts.length; i += batch) {
      const slice = req.texts.slice(i, i + batch);
      const json = await this.post<{
        predictions?: { embeddings?: { values?: number[]; statistics?: { token_count?: number } } }[];
      }>(
        this.url(req.model, "predict"),
        {
          instances: slice.map((content) => ({ content, ...(req.taskType ? { task_type: req.taskType } : {}) })),
          ...(req.dimensions ? { parameters: { outputDimensionality: req.dimensions } } : {}),
        },
        req.model,
      );
      const preds = json.predictions ?? [];
      if (preds.length !== slice.length) throw new LlmError("invalid_output", "The embedding service returned an unexpected number of vectors.");
      for (const p of preds) {
        const values = p.embeddings?.values;
        if (!values?.length) throw new LlmError("invalid_output", "The embedding service returned an empty vector.");
        vectors.push(values);
        tokens += p.embeddings?.statistics?.token_count ?? 0;
      }
    }
    return { vectors, usage: { inputTokens: tokens } };
  }
}

function backoff(attempt: number): number {
  return Math.min(30_000, 1000 * 2 ** attempt) + Math.floor(Math.random() * 250);
}

function parseAndValidate<T>(text: string, schema: z.ZodType<T>): { ok: true; data: T } | { ok: false; problem: string } {
  if (!text) return { ok: false, problem: "the reply was empty" };
  // Tolerate a ```json fence even though JSON mode shouldn't produce one.
  const stripped = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let raw: unknown;
  try {
    raw = JSON.parse(stripped);
  } catch (e) {
    return { ok: false, problem: `it was not parseable JSON (${(e as Error).message})` };
  }
  const result = schema.safeParse(raw);
  if (result.success) return { ok: true, data: result.data };
  const issues = result.error.issues.slice(0, 5).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
  return { ok: false, problem: issues.join("; ") };
}

function networkError(err: unknown): LlmError {
  const e = err as { message?: string; cause?: { code?: string; message?: string } };
  const code = e.cause?.code ?? "";
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/i.test(code)) {
    return new LlmError(
      "network",
      "TLS certificate verification failed reaching Google. If your network inspects HTTPS traffic, point NODE_EXTRA_CA_CERTS at your organization's CA bundle and restart the app.",
      false,
    );
  }
  if (e.message && /aborted|timeout/i.test(e.message)) return new LlmError("network", "The request to Vertex AI timed out.", true);
  return new LlmError("network", `Can't reach Vertex AI (${code || e.cause?.message || e.message || "network error"}). Check your internet connection.`, true);
}

/** Turn an HTTP error from Vertex into an LlmError whose message says what to fix. */
export function classify(status: number, body: VertexErrorBody, model: string, o: Pick<VertexOptions, "projectId" | "location">): LlmError {
  const message = body.error?.message ?? `HTTP ${status}`;
  const reason = body.error?.details?.find((d) => d.reason)?.reason ?? "";
  const gcpStatus = body.error?.status ?? "";

  if (status === 401) return new LlmError("auth", "Google rejected the service-account credentials. Check or re-upload the key file in Settings.");
  if (status === 403) {
    if (reason === "SERVICE_DISABLED" || /has not been used|is disabled|enable it/i.test(message)) {
      return new LlmError(
        "api_disabled",
        `The Vertex AI API is not enabled for project ${o.projectId}. Enable "Vertex AI API" in the Google Cloud console (APIs & Services) and try again.`,
      );
    }
    return new LlmError(
      "permission",
      `The service account isn't allowed to use Vertex AI in project ${o.projectId}. Grant it the "Vertex AI User" role (roles/aiplatform.user). Google said: ${message}`,
    );
  }
  if (status === 404) {
    return new LlmError("model_not_found", `Model "${model}" wasn't found in ${o.location} for project ${o.projectId}. Check the model name and region in Settings.`);
  }
  if (status === 429 || gcpStatus === "RESOURCE_EXHAUSTED") {
    return new LlmError("quota", "Vertex AI is rate-limiting this project (quota exceeded). Wait a minute and retry, or request a higher quota.", true);
  }
  if (status === 400) return new LlmError("invalid_request", `Vertex AI rejected the request: ${message}`);
  if (status >= 500) return new LlmError("server", `Vertex AI had a temporary problem (HTTP ${status}).`, true);
  return new LlmError("server", `Vertex AI returned HTTP ${status}: ${message}`);
}
