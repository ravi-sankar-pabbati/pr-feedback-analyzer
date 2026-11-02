import { beforeAll, describe, expect, it } from "vitest";
import { resetKeyCache } from "../crypto";
import { schema } from "../db";
import { redact } from "../logger";
import { getPublicSettings, getSecret, updateSettings } from "../settings";
import { memoryDb } from "./helpers";

beforeAll(() => {
  process.env.APP_SECRET = "test-secret-for-unit-tests";
  resetKeyCache();
});

const SA = JSON.stringify({
  type: "service_account",
  project_id: "proj-1",
  client_email: "svc@proj-1.iam.gserviceaccount.com",
  private_key: "-----BEGIN PRIVATE KEY-----\nABCDEF\n-----END PRIVATE KEY-----\n",
});

describe("settings", () => {
  it("stores secrets as ciphertext and never exposes plaintext", () => {
    const { db } = memoryDb();
    updateSettings({ githubToken: "ghp_abcdefghij1234567890", llm: { credentialsJson: SA } }, db);

    const rows = db.select().from(schema.settings).all();
    for (const row of rows.filter((r) => r.isSecret)) {
      expect(row.value).not.toContain("ghp_abcdefghij");
      expect(row.value).not.toContain("PRIVATE KEY");
    }
    expect(getSecret("github.token", db)).toBe("ghp_abcdefghij1234567890");

    const pub = getPublicSettings(db);
    expect(pub.githubToken).toEqual({ set: true, last4: "7890" });
    expect(pub.llm.credentialsJson).toEqual({
      set: true,
      projectId: "proj-1",
      clientEmail: "svc@proj-1.iam.gserviceaccount.com",
    });
    const serialized = JSON.stringify(pub);
    expect(serialized).not.toContain("ghp_abcdefghij");
    expect(serialized).not.toContain("PRIVATE KEY");
  });

  it("clears a secret with null and keeps unspecified fields", () => {
    const { db } = memoryDb();
    updateSettings({ githubToken: "ghp_abcdefghij1234567890", budgetCapUsd: 12 }, db);
    updateSettings({ githubToken: null }, db);
    const pub = getPublicSettings(db);
    expect(pub.githubToken.set).toBe(false);
    expect(pub.budgetCapUsd).toBe(12);
  });

  it("rejects malformed service-account JSON and unknown fields", () => {
    const { db } = memoryDb();
    expect(() => updateSettings({ llm: { credentialsJson: '{"hello":1}' } }, db)).toThrow(/service-account/);
    expect(() => updateSettings({ bogus: 1 }, db)).toThrow();
  });

  it("redacts registered secrets and token patterns from log output", () => {
    const { db } = memoryDb();
    updateSettings({ githubToken: "ghp_abcdefghij1234567890" }, db);
    getSecret("github.token", db); // registers value with the logger
    expect(redact("token is ghp_abcdefghij1234567890 ok")).not.toContain("ghp_abcdefghij");
    expect(redact("Authorization: Bearer abc.def.ghi")).toContain("[REDACTED]");
  });
});
