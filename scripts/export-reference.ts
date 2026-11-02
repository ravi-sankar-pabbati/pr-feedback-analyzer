/**
 * Write a project's generated files (skills, checklist, report, CSV tables) to a folder, so a finished run can be kept
 * as a reference deliverable next to the code.
 *
 *   npx tsx scripts/export-reference.ts <projectId> [outputFolder]
 */
import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { unzipSync } from "fflate";
import { buildZip } from "../src/server/artifacts/service";
import { getDb } from "../src/server/db";
import { getProject } from "../src/server/projects";

const id = Number(process.argv[2]);
if (!Number.isInteger(id)) {
  console.error("Usage: npx tsx scripts/export-reference.ts <projectId> [outputFolder]");
  process.exit(1);
}
const db = getDb();
const project = getProject(id, db);
const out = path.resolve(process.argv[3] ?? path.join("reference", `${project.owner}-${project.name}`));
rmSync(out, { recursive: true, force: true });
for (const [name, bytes] of Object.entries(unzipSync(buildZip(db, id)))) {
  const file = path.join(out, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(bytes));
}
console.log(`Wrote the generated files for ${project.owner}/${project.name} to ${out}`);
