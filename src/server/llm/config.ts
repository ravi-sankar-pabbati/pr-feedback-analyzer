import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { getDb, type Db } from "../db";
import { getSecret, getSetting } from "../settings";
import { FAKE_LLM_ENABLED, FakeLlmProvider } from "./fake";
import { LlmError, type LlmProvider } from "./types";
import { VertexProvider, type ServiceAccount } from "./vertex";

export const DEFAULTS = {
  location: "us-central1",
  modelBulk: "gemini-2.5-flash",
  modelStrong: "gemini-2.5-pro",
  modelEmbedding: "gemini-embedding-001",
} as const;

export interface LlmConfig {
  projectId: string;
  location: string;
  models: { bulk: string; strong: string; embedding: string };
  credentials: ServiceAccount;
  /** Where the credentials came from, for the Settings page (never the key itself). */
  credentialsSource: "uploaded" | "path" | "environment";
  clientEmail: string;
}

function parseKey(text: string, source: string): ServiceAccount {
  try {
    const sa = JSON.parse(text) as Partial<ServiceAccount>;
    if (!sa.client_email || !sa.private_key) throw new Error("missing fields");
    return sa as ServiceAccount;
  } catch {
    throw new LlmError("not_configured", `The Vertex AI credentials (${source}) aren't a valid service-account JSON key.`);
  }
}

/** Resolve Vertex AI settings: uploaded key > key file path > GOOGLE_APPLICATION_CREDENTIALS; sensible defaults for the rest. */
export function resolveLlmConfig(db: Db = getDb()): LlmConfig {
  if (FAKE_LLM_ENABLED()) {
    // End-to-end test mode: no credentials needed (see scripts/e2e.ts).
    return {
      projectId: "e2e",
      location: DEFAULTS.location,
      models: { bulk: DEFAULTS.modelBulk, strong: DEFAULTS.modelStrong, embedding: DEFAULTS.modelEmbedding },
      credentials: { client_email: "e2e@example.invalid", private_key: "unused" } as ServiceAccount,
      credentialsSource: "environment",
      clientEmail: "e2e@example.invalid",
    };
  }
  let credentials: ServiceAccount | null = null;
  let source: LlmConfig["credentialsSource"] = "uploaded";

  const uploaded = getSecret("llm.credentialsJson", db);
  if (uploaded) {
    credentials = parseKey(uploaded, "uploaded");
  } else {
    const fromSettings = getSetting("llm.credentialsPath", db);
    const configured = fromSettings ?? process.env.GOOGLE_APPLICATION_CREDENTIALS ?? null;
    if (configured) {
      source = fromSettings ? "path" : "environment";
      const file = path.resolve(process.cwd(), configured);
      if (!existsSync(file)) throw new LlmError("not_configured", `The credentials file ${configured} doesn't exist. Check the path in Settings.`);
      credentials = parseKey(readFileSync(file, "utf8"), configured);
    }
  }
  if (!credentials) {
    throw new LlmError("not_configured", "Vertex AI isn't configured. Add a service-account key (path or upload) in Settings > LLM.");
  }

  const projectId = getSetting("llm.projectId", db) ?? credentials.project_id;
  if (!projectId) throw new LlmError("not_configured", "Set the Google Cloud project ID in Settings > LLM.");

  return {
    projectId,
    location: getSetting("llm.location", db) ?? DEFAULTS.location,
    models: {
      bulk: getSetting("llm.model.bulk", db) ?? DEFAULTS.modelBulk,
      strong: getSetting("llm.model.strong", db) ?? DEFAULTS.modelStrong,
      embedding: getSetting("llm.model.embedding", db) ?? DEFAULTS.modelEmbedding,
    },
    credentials,
    credentialsSource: source,
    clientEmail: credentials.client_email,
  };
}

export function getLlmProvider(db: Db = getDb(), cfg: LlmConfig = resolveLlmConfig(db)): LlmProvider {
  if (FAKE_LLM_ENABLED()) return new FakeLlmProvider();
  return new VertexProvider({ projectId: cfg.projectId, location: cfg.location, credentials: cfg.credentials });
}

/** The configured bulk model name, without requiring credentials (used for status displays). */
export function bulkModelName(db: Db = getDb()): string {
  return getSetting("llm.model.bulk", db) ?? DEFAULTS.modelBulk;
}
