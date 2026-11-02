import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";

const PREFIX = "v1";
const SALT = "pr-feedback-analyzer/settings"; // static salt; the secret itself carries the entropy

let cachedKey: Buffer | null = null;

function readSecretFromEnvFile(file: string): string | undefined {
  if (!existsSync(file)) return undefined;
  const match = readFileSync(file, "utf8").match(/^APP_SECRET=(.+)$/m);
  return match?.[1]?.trim() || undefined;
}

/**
 * Resolve APP_SECRET from the environment or .env.local, generating and persisting one on first run.
 * The web server and worker are separate processes, so we re-read the file before generating.
 */
export function resolveAppSecret(cwd = process.cwd()): string {
  if (process.env.APP_SECRET) return process.env.APP_SECRET;
  const file = path.join(cwd, ".env.local");
  let secret = readSecretFromEnvFile(file);
  if (!secret) {
    secret = randomBytes(32).toString("hex");
    try {
      // 'wx'-style race protection: re-check right before appending.
      secret = readSecretFromEnvFile(file) ?? secret;
      if (!readSecretFromEnvFile(file)) {
        appendFileSync(file, `${existsSync(file) ? "\n" : ""}APP_SECRET=${secret}\n`);
        console.log("[info] Generated APP_SECRET and saved it to .env.local (used to encrypt stored secrets).");
      }
    } catch {
      // Read-only filesystem: fall back to an in-memory secret (stored secrets won't survive restart).
    }
  }
  process.env.APP_SECRET = secret;
  return secret;
}

function getKey(): Buffer {
  if (!cachedKey) cachedKey = scryptSync(resolveAppSecret(), SALT, 32);
  return cachedKey;
}

/** Test hook. */
export function resetKeyCache(): void {
  cachedKey = null;
}

export function encrypt(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getKey(), iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [PREFIX, iv.toString("base64"), tag.toString("base64"), ct.toString("base64")].join(":");
}

export function decrypt(payload: string): string {
  const [prefix, iv, tag, ct] = payload.split(":");
  if (prefix !== PREFIX || !iv || !tag || !ct) throw new Error("Unrecognized ciphertext format");
  const decipher = createDecipheriv("aes-256-gcm", getKey(), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64")), decipher.final()]).toString("utf8");
}
