// Spawned by concurrency.test.ts: hammers the shared DB file with writes.
import { openDatabase, runMigrations, schema } from "../db";

const [file, tag] = process.argv.slice(2);
const { db } = openDatabase(file);
runMigrations(db);
for (let i = 0; i < 300; i++) {
  db.insert(schema.settings).values({ key: `${tag}-${i}`, value: String(i) }).run();
  db.select().from(schema.settings).limit(5).all();
}
