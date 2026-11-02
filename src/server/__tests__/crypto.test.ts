import { beforeAll, describe, expect, it } from "vitest";
import { decrypt, encrypt, resetKeyCache } from "../crypto";

beforeAll(() => {
  process.env.APP_SECRET = "test-secret-for-unit-tests";
  resetKeyCache();
});

describe("crypto", () => {
  it("round-trips", () => {
    expect(decrypt(encrypt("ghp_supersecret"))).toBe("ghp_supersecret");
  });
  it("uses a fresh IV each time", () => {
    expect(encrypt("same")).not.toBe(encrypt("same"));
  });
  it("rejects tampered ciphertext", () => {
    const parts = encrypt("hello").split(":");
    parts[3] = Buffer.from("tampered").toString("base64");
    expect(() => decrypt(parts.join(":"))).toThrow();
  });
});
