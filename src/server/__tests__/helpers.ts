import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openDatabase, runMigrations } from "../db";

export function memoryDb() {
  const handle = openDatabase(":memory:");
  runMigrations(handle.db);
  return handle;
}

export function tempDbPath() {
  return path.join(mkdtempSync(path.join(tmpdir(), "prfa-")), "test.db");
}
