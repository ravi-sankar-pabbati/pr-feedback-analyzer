/* eslint-disable @typescript-eslint/no-explicit-any -- scripted fetch bodies are intentionally untyped */
import { beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { resetKeyCache } from "../../crypto";
import { schema } from "../../db";
import { memoryDb } from "../../__tests__/helpers";
import { updateSettings } from "../../settings";
import { toVertexSchema } from "../json-schema";
import { costUsd, estimateTokens, priceFor } from "../pricing";
import { defaultRedactor } from "../redact";
import { LlmError } from "../types";
import { assertWithinBudget, budgetStatus, recordCall, spentUsd } from "../usage";
import { VertexProvider, classify } from "../vertex";

beforeAll(() => {
  process.env.APP_SECRET = "test-secret-for-unit-tests";
  resetKeyCache();
});

type Reply = { status?: number; body: unknown; headers?: Record<string, string> } | Error;

/** Scripted fetch: returns the queued replies in order and records every request. */
function scripted(replies: Reply[]) {
  const calls: { url: string; headers: Record<string, string>; body: any }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
    const r = replies[Math.min(calls.length - 1, replies.length - 1)];
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { "content-type": "application/json", ...(r.headers ?? {}) } });
  }) as unknown as typeof fetch;
  const provider = new VertexProvider({
    projectId: "proj-1",
    location: "us-central1",
    credentials: { client_email: "svc@x", private_key: "k" },
    fetchImpl,
    getAccessToken: async () => "tok-123",
    sleep: async () => {},
    maxRetries: 2,
  });
  return { provider, calls };
}

const ok = (text: string, usage: Record<string, number> = { promptTokenCount: 100, candidatesTokenCount: 20, thoughtsTokenCount: 300 }) => ({
  body: { candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }], usageMetadata: usage },
});

const Answer = z.object({ category: z.string(), confidence: z.number(), note: z.string().nullable() });
const req = { model: "gemini-2.5-pro", prompt: "classify this", schema: Answer };

describe("VertexProvider.completeJson", () => {
  it("sends an authenticated structured-output request to the right regional endpoint", async () => {
    const { provider, calls } = scripted([ok('{"category":"Testing","confidence":0.9,"note":null}')]);
    const r = await provider.completeJson({ ...req, system: "You are strict.", maxOutputTokens: 4000, thinkingBudget: 0 });
    expect(r.data).toEqual({ category: "Testing", confidence: 0.9, note: null });
    const c = calls[0];
    expect(c.url).toBe("https://us-central1-aiplatform.googleapis.com/v1/projects/proj-1/locations/us-central1/publishers/google/models/gemini-2.5-pro:generateContent");
    expect(c.headers.Authorization).toBe("Bearer tok-123");
    expect(c.body.systemInstruction.parts[0].text).toBe("You are strict.");
    expect(c.body.generationConfig).toMatchObject({ responseMimeType: "application/json", maxOutputTokens: 4000, thinkingConfig: { thinkingBudget: 0 } });
    const schemaSent = c.body.generationConfig.responseSchema;
    expect(schemaSent.type).toBe("object");
    expect(JSON.stringify(schemaSent)).not.toMatch(/additionalProperties|\$schema|anyOf/);
    expect(schemaSent.properties.note.nullable).toBe(true);
  });

  it("counts thinking tokens as output tokens (they are billed)", async () => {
    const { provider } = scripted([ok('{"category":"A","confidence":1,"note":null}')]);
    const r = await provider.completeJson(req);
    expect(r.usage).toEqual({ inputTokens: 100, outputTokens: 320, thinkingTokens: 300 });
    expect(r.attempts).toBe(1);
  });

  it("ignores thought parts and tolerates a ```json fence", async () => {
    const { provider } = scripted([
      { body: { candidates: [{ content: { parts: [{ text: "reasoning...", thought: true }, { text: '```json\n{"category":"A","confidence":0.5,"note":"n"}\n```' }] } }] } },
    ]);
    expect((await provider.completeJson(req)).data.note).toBe("n");
  });

  it("repairs an invalid reply once, showing the model its own output and the problem", async () => {
    const { provider, calls } = scripted([ok('{"category":"A"}'), ok('{"category":"A","confidence":0.7,"note":null}')]);
    const r = await provider.completeJson(req);
    expect(r.attempts).toBe(2);
    expect(r.usage.inputTokens).toBe(200); // both attempts are billed
    const turns = calls[1].body.contents;
    expect(turns.map((t: any) => t.role)).toEqual(["user", "model", "user"]);
    expect(turns[1].parts[0].text).toBe('{"category":"A"}');
    expect(turns[2].parts[0].text).toMatch(/confidence/);
  });

  it("gives up with invalid_output when the repair also fails", async () => {
    const { provider, calls } = scripted([ok("not json"), ok("still not json")]);
    await expect(provider.completeJson(req)).rejects.toMatchObject({ kind: "invalid_output" });
    expect(calls).toHaveLength(2);
  });

  it("reports truncation and empty/blocked answers clearly", async () => {
    await expect(scripted([{ body: { candidates: [{ content: { parts: [{ text: "{" }] }, finishReason: "MAX_TOKENS" }] } }]).provider.completeJson(req)).rejects.toMatchObject({ kind: "truncated" });
    await expect(scripted([{ body: { promptFeedback: { blockReason: "SAFETY" } } }]).provider.completeJson(req)).rejects.toMatchObject({ kind: "safety", message: expect.stringContaining("SAFETY") });
  });

  it("retries 429 and 5xx with backoff, then succeeds", async () => {
    const good = ok('{"category":"A","confidence":1,"note":null}');
    const { provider, calls } = scripted([{ status: 429, body: { error: { status: "RESOURCE_EXHAUSTED", message: "slow down" } } }, { status: 503, body: {} }, good]);
    expect((await provider.completeJson(req)).data.category).toBe("A");
    expect(calls).toHaveLength(3);
  });

  it("stops retrying after maxRetries and surfaces the quota error", async () => {
    const { provider, calls } = scripted([{ status: 429, body: { error: { status: "RESOURCE_EXHAUSTED", message: "x" } } }]);
    await expect(provider.completeJson(req)).rejects.toMatchObject({ kind: "quota" });
    expect(calls).toHaveLength(3); // 1 + 2 retries
  });

  it("retries once without the response schema if Vertex rejects the schema", async () => {
    const { provider, calls } = scripted([
      { status: 400, body: { error: { message: "Invalid JSON payload: responseSchema unsupported field" } } },
      ok('{"category":"A","confidence":1,"note":null}'),
    ]);
    await provider.completeJson(req);
    expect(calls[0].body.generationConfig.responseSchema).toBeDefined();
    expect(calls[1].body.generationConfig.responseSchema).toBeUndefined();
  });

  it("explains network and certificate failures", async () => {
    const cert = Object.assign(new TypeError("fetch failed"), { cause: { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" } });
    await expect(scripted([cert]).provider.completeJson(req)).rejects.toMatchObject({ kind: "network", message: expect.stringContaining("NODE_EXTRA_CA_CERTS") });
    const down = Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
    await expect(scripted([down]).provider.completeJson(req)).rejects.toMatchObject({ kind: "network", message: expect.stringContaining("ENOTFOUND") });
  });
});

describe("error classification gives actionable messages", () => {
  const o = { projectId: "proj-1", location: "us-central1" };
  it.each([
    [401, {}, "auth", /credentials/],
    [403, { error: { status: "PERMISSION_DENIED", message: "denied" } }, "permission", /roles\/aiplatform\.user/],
    [403, { error: { message: "Vertex AI API has not been used in project 1 before or it is disabled. Enable it" } }, "api_disabled", /not enabled/],
    [403, { error: { message: "x", details: [{ reason: "SERVICE_DISABLED" }] } }, "api_disabled", /Vertex AI API/],
    [404, {}, "model_not_found", /gemini-x.*us-central1/],
    [429, {}, "quota", /rate-limiting/],
    [400, { error: { message: "bad field" } }, "invalid_request", /bad field/],
    [503, {}, "server", /temporary/],
  ] as const)("HTTP %s -> %s", (status, body, kind, text) => {
    const e = classify(status, body as never, "gemini-x", o);
    expect(e.kind).toBe(kind);
    expect(e.message).toMatch(text);
  });
});

describe("VertexProvider.embed", () => {
  const emb = (n: number, tokens = 5) => ({ body: { predictions: Array.from({ length: n }, () => ({ embeddings: { values: [0.1, 0.2, 0.3], statistics: { token_count: tokens } } })) } });

  it("batches classic embedding models and passes task type and dimensions", async () => {
    const { provider, calls } = scripted([emb(20), emb(5)]);
    const r = await provider.embed({ model: "text-embedding-005", texts: Array.from({ length: 25 }, (_, i) => `t${i}`), taskType: "CLUSTERING", dimensions: 256 });
    expect(r.vectors).toHaveLength(25);
    expect(r.usage.inputTokens).toBe(125);
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toMatch(/text-embedding-005:predict$/);
    expect(calls[0].body.instances[0]).toEqual({ content: "t0", task_type: "CLUSTERING" });
    expect(calls[0].body.parameters).toEqual({ outputDimensionality: 256 });
  });

  it("sends gemini-embedding-001 one input per request", async () => {
    const { provider, calls } = scripted([emb(1)]);
    await provider.embed({ model: "gemini-embedding-001", texts: ["a", "b", "c"] });
    expect(calls).toHaveLength(3);
  });

  it("fails loudly on a malformed response", async () => {
    const { provider } = scripted([{ body: { predictions: [] } }]);
    await expect(provider.embed({ model: "gemini-embedding-001", texts: ["a"] })).rejects.toBeInstanceOf(LlmError);
  });
});

describe("schema conversion", () => {
  it("keeps the supported OpenAPI subset and expresses nullability", () => {
    const s = toVertexSchema(z.object({ a: z.string().describe("the a"), b: z.array(z.object({ id: z.number().int() })), c: z.enum(["x", "y"]), d: z.number().nullable() })) as any;
    expect(s.properties.a).toMatchObject({ type: "string", description: "the a" });
    expect(s.properties.b.items.properties.id.type).toBe("integer");
    expect(s.properties.c.enum).toEqual(["x", "y"]);
    expect(s.properties.d).toMatchObject({ type: "number", nullable: true });
    expect(s.required).toEqual(expect.arrayContaining(["a", "b", "c", "d"]));
  });
});

describe("pricing", () => {
  it("prices known models, prefix matches and unknown models (conservatively)", () => {
    expect(costUsd("gemini-2.5-pro", { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBeCloseTo(11.25);
    expect(priceFor("gemini-2.5-pro-preview-06-05").known).toBe(true);
    expect(priceFor("gemini-2.5-flash-lite").price.inputPerM).toBe(0.1); // longest prefix wins over gemini-2.5-flash
    expect(priceFor("mystery-model")).toMatchObject({ known: false });
    expect(costUsd("mystery-model", { inputTokens: 1_000_000, outputTokens: 0 })).toBeCloseTo(1.25);
    expect(costUsd("gemini-2.5-pro", { inputTokens: 1000, outputTokens: 1000 }, { "gemini-2.5-pro": { inputPerM: 2, outputPerM: 20 } })).toBeCloseTo(0.022);
    expect(estimateTokens("a".repeat(320))).toBe(100);
  });
});

describe("redaction", () => {
  it("removes secrets and emails but leaves ordinary code and prose alone", () => {
    // Assembled at runtime so secret scanners don't flag this dummy key in source.
    const fakeGoogleKey = "AIza" + "SyA" + "1234567890".repeat(3) + "12";
    const input = [
      "token ghp_abcdefghij1234567890ABCD leaked",
      `AKIAIOSFODNN7EXAMPLE and ${fakeGoogleKey}`,
      'config: api_key = "sk_live_abcdefghijklmnop"',
      "Authorization: Bearer abcdefghijklmnopqrstuvwx",
      "mail me at jane.doe@example.com",
      "-----BEGIN PRIVATE KEY-----\nMIIEvQ\n-----END PRIVATE KEY-----",
    ].join("\n");
    const out = defaultRedactor(input);
    for (const secret of ["ghp_abcdefghij", "AKIAIOSFODNN7", "AIzaSyA1234", "sk_live_abcdef", "abcdefghijklmnopqrstuvwx", "jane.doe@", "MIIEvQ"]) expect(out).not.toContain(secret);
    expect(out).toContain("[REDACTED");
    const plain = "Why not use `Array.map` here? See #123 and src/app/index.ts:42";
    expect(defaultRedactor(plain)).toBe(plain);
  });
});

describe("usage and budget", () => {
  it("records calls, totals spend per project, and enforces the cap", () => {
    const { db } = memoryDb();
    const p = db.insert(schema.projects).values({ repoUrl: "x", owner: "o", name: "n" }).returning().get();
    const cost = recordCall(db, { projectId: p.id, purpose: "taxonomy", model: "gemini-2.5-pro", promptVersion: "v1", usage: { inputTokens: 100_000, outputTokens: 10_000 } });
    expect(cost).toBeCloseTo(0.225);
    expect(spentUsd(db, p.id)).toBeCloseTo(0.225);

    updateSettings({ budgetCapUsd: 1 }, db);
    expect(budgetStatus(db, p.id, 0.5)).toMatchObject({ capUsd: 1, withinBudget: true });
    expect(assertWithinBudget(db, p.id, 0.5).remainingUsd).toBeCloseTo(0.775);
    expect(() => assertWithinBudget(db, p.id, 0.9)).toThrow(/budget/i);
  });
});
