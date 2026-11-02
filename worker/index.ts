// Background worker process: polls the persisted `jobs` table and runs registered handlers.
import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });
import { getDb } from "../src/server/db";
import { registerAllHandlers } from "../src/server/jobs/handlers";
import { JobRunner } from "../src/server/jobs/runner";
import { logger } from "../src/server/logger";

registerAllHandlers();
const runner = new JobRunner(getDb());
runner.start();
logger.info("Worker started; polling for jobs.");

const shutdown = async () => {
  logger.info("Worker shutting down...");
  await runner.stop();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
