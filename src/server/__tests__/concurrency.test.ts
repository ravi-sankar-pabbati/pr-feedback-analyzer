import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { openDatabase } from "../db";
import { schema } from "../db";
import { tempDbPath } from "./helpers";

function run(file: string, tag: string) {
  return new Promise<{ code: number | null; stderr: string }>((resolve) => {
    const p = spawn("npx", ["tsx", "src/server/__tests__/concurrency.helper.ts", file, tag], {
      shell: true,
      cwd: process.cwd(),
    });
    let stderr = "";
    p.stderr.on("data", (d) => (stderr += d));
    p.on("close", (code) => resolve({ code, stderr }));
  });
}

describe("two processes sharing one SQLite file", () => {
  it("write concurrently without SQLITE_BUSY", async () => {
    const file = tempDbPath();
    // Create schema first so the two writers don't race on the initial migration.
    const { db } = openDatabase(file);
    const { runMigrations } = await import("../db");
    runMigrations(db);

    const [a, b] = await Promise.all([run(file, "a"), run(file, "b")]);
    expect(a.stderr).not.toMatch(/SQLITE_BUSY/);
    expect(b.stderr).not.toMatch(/SQLITE_BUSY/);
    expect([a.code, b.code]).toEqual([0, 0]);
    expect(db.select().from(schema.settings).all()).toHaveLength(600);
  }, 60000);
});
