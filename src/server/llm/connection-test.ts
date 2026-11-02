import { z } from "zod";
import { getDb, type Db } from "../db";
import { getLlmProvider, resolveLlmConfig } from "./config";
import { LlmError, type LlmProvider } from "./types";
import { recordCall } from "./usage";

export interface ConnectionCheck {
  name: string;
  model: string;
  ok: boolean;
  ms: number;
  /** Plain-language failure with what to do about it. */
  error?: string;
}

export interface ConnectionResult {
  ok: boolean;
  projectId: string;
  location: string;
  clientEmail: string;
  credentialsSource: string;
  checks: ConnectionCheck[];
}

const Ping = z.object({ ok: z.boolean() });

/**
 * Make one tiny request to each configured model (strong, bulk, embedding) so Settings can say exactly what's wrong:
 * missing permission, API not enabled, unknown model or region, bad key. Costs a fraction of a cent.
 */
export async function testConnection(db: Db = getDb(), provider?: LlmProvider): Promise<ConnectionResult> {
  const cfg = resolveLlmConfig(db); // throws a clear "not configured" error if the key is missing
  const llm = provider ?? getLlmProvider(db, cfg);
  const checks: ConnectionCheck[] = [];

  const run = async (name: string, model: string, fn: () => Promise<void>) => {
    const t0 = Date.now();
    try {
      await fn();
      checks.push({ name, model, ok: true, ms: Date.now() - t0 });
    } catch (e) {
      checks.push({ name, model, ok: false, ms: Date.now() - t0, error: e instanceof LlmError ? e.message : (e as Error).message });
    }
  };

  const generate = (model: string, purpose: string) => async () => {
    const r = await llm.completeJson({ model, prompt: 'Reply with the JSON {"ok": true}', schema: Ping, maxOutputTokens: 1024 });
    recordCall(db, { projectId: null, purpose, model: r.model, usage: r.usage });
    if (!r.data.ok) throw new Error("The model answered, but not as instructed.");
  };

  await run("Strong model (taxonomy, generation)", cfg.models.strong, generate(cfg.models.strong, "connection-test"));
  if (cfg.models.bulk !== cfg.models.strong) await run("Bulk model (classification)", cfg.models.bulk, generate(cfg.models.bulk, "connection-test"));
  await run("Embedding model (clustering)", cfg.models.embedding, async () => {
    const r = await llm.embed({ model: cfg.models.embedding, texts: ["connection test"], taskType: "CLUSTERING" });
    if (!r.vectors[0]?.length) throw new Error("The embedding model returned an empty vector.");
  });

  return {
    ok: checks.every((c) => c.ok),
    projectId: cfg.projectId,
    location: cfg.location,
    clientEmail: cfg.clientEmail,
    credentialsSource: cfg.credentialsSource,
    checks,
  };
}
