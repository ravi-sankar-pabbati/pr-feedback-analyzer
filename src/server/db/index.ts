import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { mkdirSync } from "node:fs";
import path from "node:path";
import * as schema from "./schema";

/** Drizzle handle plus the underlying better-sqlite3 connection (`$client`) for bulk work with prepared statements. */
export type Db = BetterSQLite3Database<typeof schema> & { $client: Database.Database };

export function openDatabase(file: string): { db: Db; sqlite: Database.Database } {
  if (file !== ":memory:") mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const sqlite = new Database(file);
  // WAL lets the web server and the worker read/write the same file concurrently.
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 5000");
  sqlite.pragma("synchronous = NORMAL");
  return { db: drizzle(sqlite, { schema }), sqlite };
}

export function runMigrations(db: Db): void {
  migrate(db, { migrationsFolder: path.resolve(process.cwd(), "drizzle") });
}

// One connection per process; kept on globalThis so Next.js dev hot reloads don't leak handles.
const g = globalThis as unknown as { __prfaDb?: { db: Db; sqlite: Database.Database } };

export function getDb(): Db {
  if (!g.__prfaDb) {
    const handle = openDatabase(process.env.DATABASE_PATH ?? "./data/app.db");
    runMigrations(handle.db);
    g.__prfaDb = handle;
  }
  return g.__prfaDb.db;
}

export { schema };
