import { eq } from "drizzle-orm";
import { z } from "zod";
import { decrypt, encrypt } from "./crypto";
import { getDb, schema, type Db } from "./db";
import { ApiError } from "./errors";
import { DEFAULT_BOT_PATTERNS } from "./filter/bots";
import { registerSecret } from "./logger";

const { settings } = schema;

// --- low-level key/value store -------------------------------------------------

export function getSetting(key: string, db: Db = getDb()): string | null {
  const row = db.select().from(settings).where(eq(settings.key, key)).get();
  if (!row || row.value == null) return null;
  return row.isSecret ? decrypt(row.value) : row.value;
}

export function setSetting(key: string, value: string, db: Db = getDb()): void {
  db.insert(settings)
    .values({ key, value, isSecret: 0 })
    .onConflictDoUpdate({ target: settings.key, set: { value, isSecret: 0 } })
    .run();
}

export function getSecret(key: string, db: Db = getDb()): string | null {
  const value = getSetting(key, db);
  registerSecret(value);
  return value;
}

export function setSecret(key: string, value: string, db: Db = getDb()): void {
  registerSecret(value);
  const encrypted = encrypt(value);
  db.insert(settings)
    .values({ key, value: encrypted, isSecret: 1 })
    .onConflictDoUpdate({ target: settings.key, set: { value: encrypted, isSecret: 1 } })
    .run();
}

export function deleteSetting(key: string, db: Db = getDb()): void {
  db.delete(settings).where(eq(settings.key, key)).run();
}

// --- typed application settings -------------------------------------------------

const KEYS = {
  githubToken: "github.token", // secret
  llmProjectId: "llm.projectId",
  llmLocation: "llm.location",
  llmModelBulk: "llm.model.bulk",
  llmModelStrong: "llm.model.strong",
  llmModelEmbedding: "llm.model.embedding",
  llmCredentialsPath: "llm.credentialsPath",
  llmCredentialsJson: "llm.credentialsJson", // secret (uploaded service-account JSON)
  botPatterns: "bot.patterns",
  botAllowList: "bot.allowList",
  noiseRules: "noise.rules",
  noiseBuiltinDisabled: "noise.builtinDisabled",
  budgetCapUsd: "budget.capUsd",
} as const;

export { DEFAULT_BOT_PATTERNS };

function isValidRegex(pattern: string): boolean {
  try {
    new RegExp(pattern, "i");
    return true;
  } catch {
    return false;
  }
}
export const DEFAULT_BUDGET_CAP_USD = 5;

/** Fields the client may write. Secret fields: a string sets the value, null clears it. */
export const settingsUpdateSchema = z
  .object({
    githubToken: z.string().trim().min(1).nullable(),
    llm: z
      .object({
        projectId: z.string().trim().min(1).nullable(),
        location: z.string().trim().min(1).nullable(),
        modelBulk: z.string().trim().min(1).nullable(),
        modelStrong: z.string().trim().min(1).nullable(),
        modelEmbedding: z.string().trim().min(1).nullable(),
        credentialsPath: z.string().trim().min(1).nullable(),
        credentialsJson: z.string().min(1).nullable(),
      })
      .partial(),
    botPatterns: z.array(z.string().trim().min(1)),
    botAllowList: z.array(z.string().trim().min(1)),
    noiseRules: z.array(
      z.object({
        id: z.string().min(1),
        label: z.string(),
        pattern: z.string().min(1).refine(isValidRegex, "Not a valid regular expression"),
        enabled: z.boolean(),
      }),
    ),
    /** Ids of built-in noise rules switched off (see filter/rules.ts). */
    noiseBuiltinDisabled: z.array(z.string()),
    budgetCapUsd: z.number().positive().max(100000),
  })
  .partial()
  .strict();

export type SettingsUpdate = z.infer<typeof settingsUpdateSchema>;

const serviceAccountSchema = z.object({
  type: z.literal("service_account"),
  project_id: z.string().min(1),
  client_email: z.string().min(1),
  private_key: z.string().min(1),
});

export function parseServiceAccount(json: string) {
  try {
    return serviceAccountSchema.parse(JSON.parse(json));
  } catch {
    throw new ApiError(
      "invalid_credentials",
      "That is not a valid Google service-account JSON (needs type, project_id, client_email, private_key).",
    );
  }
}

function applyNullable(key: string, v: string | null | undefined, secret: boolean, db: Db) {
  if (v === undefined) return;
  if (v === null) deleteSetting(key, db);
  else if (secret) setSecret(key, v, db);
  else setSetting(key, v, db);
}

export function updateSettings(input: unknown, db: Db = getDb()): void {
  const u = settingsUpdateSchema.parse(input);
  if (u.llm?.credentialsJson) parseServiceAccount(u.llm.credentialsJson);

  db.transaction((tx) => {
    const t = tx as unknown as Db;
    applyNullable(KEYS.githubToken, u.githubToken, true, t);
    if (u.llm) {
      applyNullable(KEYS.llmProjectId, u.llm.projectId, false, t);
      applyNullable(KEYS.llmLocation, u.llm.location, false, t);
      applyNullable(KEYS.llmModelBulk, u.llm.modelBulk, false, t);
      applyNullable(KEYS.llmModelStrong, u.llm.modelStrong, false, t);
      applyNullable(KEYS.llmModelEmbedding, u.llm.modelEmbedding, false, t);
      applyNullable(KEYS.llmCredentialsPath, u.llm.credentialsPath, false, t);
      applyNullable(KEYS.llmCredentialsJson, u.llm.credentialsJson, true, t);
    }
    if (u.botPatterns) setSetting(KEYS.botPatterns, JSON.stringify(u.botPatterns), t);
    if (u.botAllowList) setSetting(KEYS.botAllowList, JSON.stringify(u.botAllowList), t);
    if (u.noiseRules) setSetting(KEYS.noiseRules, JSON.stringify(u.noiseRules), t);
    if (u.noiseBuiltinDisabled) setSetting(KEYS.noiseBuiltinDisabled, JSON.stringify(u.noiseBuiltinDisabled), t);
    if (u.budgetCapUsd !== undefined) setSetting(KEYS.budgetCapUsd, String(u.budgetCapUsd), t);
  });
}

export interface MaskedSecret {
  set: boolean;
  last4: string | null;
}

export interface PublicSettings {
  githubToken: MaskedSecret;
  llm: {
    projectId: string | null;
    location: string | null;
    modelBulk: string | null;
    modelStrong: string | null;
    modelEmbedding: string | null;
    credentialsPath: string | null;
    /** Non-secret facts about uploaded credentials; the private key is never exposed. */
    credentialsJson: { set: boolean; projectId: string | null; clientEmail: string | null };
  };
  botPatterns: string[];
  botAllowList: string[];
  noiseRules: { id: string; label: string; pattern: string; enabled: boolean }[];
  noiseBuiltinDisabled: string[];
  budgetCapUsd: number;
}

function mask(value: string | null): MaskedSecret {
  return { set: value != null, last4: value ? value.slice(-4) : null };
}

function readJsonArray<T>(key: string, fallback: T[], db: Db): T[] {
  const raw = getSetting(key, db);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T[];
  } catch {
    return fallback;
  }
}

/** The only settings shape that is allowed to leave the server. */
export function getPublicSettings(db: Db = getDb()): PublicSettings {
  const credsRaw = getSecret(KEYS.llmCredentialsJson, db);
  let creds: PublicSettings["llm"]["credentialsJson"] = { set: false, projectId: null, clientEmail: null };
  if (credsRaw) {
    const sa = serviceAccountSchema.safeParse(JSON.parse(credsRaw));
    creds = { set: true, projectId: sa.success ? sa.data.project_id : null, clientEmail: sa.success ? sa.data.client_email : null };
  }
  const cap = Number(getSetting(KEYS.budgetCapUsd, db));
  return {
    githubToken: mask(getSecret(KEYS.githubToken, db)),
    llm: {
      projectId: getSetting(KEYS.llmProjectId, db),
      location: getSetting(KEYS.llmLocation, db),
      modelBulk: getSetting(KEYS.llmModelBulk, db),
      modelStrong: getSetting(KEYS.llmModelStrong, db),
      modelEmbedding: getSetting(KEYS.llmModelEmbedding, db),
      credentialsPath: getSetting(KEYS.llmCredentialsPath, db),
      credentialsJson: creds,
    },
    botPatterns: readJsonArray(KEYS.botPatterns, DEFAULT_BOT_PATTERNS, db),
    botAllowList: readJsonArray(KEYS.botAllowList, [], db),
    noiseRules: readJsonArray(KEYS.noiseRules, [], db),
    noiseBuiltinDisabled: readJsonArray<string>(KEYS.noiseBuiltinDisabled, [], db),
    budgetCapUsd: Number.isFinite(cap) && cap > 0 ? cap : DEFAULT_BUDGET_CAP_USD,
  };
}
