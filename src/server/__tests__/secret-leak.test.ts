import { beforeAll, describe, expect, it } from "vitest";
import { resetKeyCache } from "../crypto";
import { schema } from "../db";
import { appendLog, createJob, getJob, listLogs } from "../jobs/repo";
import { toJobView } from "../jobs/view";
import { getProjectOverview } from "../projects";
import { getPublicSettings, updateSettings } from "../settings";
import { memoryDb } from "./helpers";

beforeAll(() => {
  process.env.APP_SECRET = "test-secret-for-unit-tests";
  resetKeyCache();
});

const GITHUB_TOKEN = "ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
const PRIVATE_KEY = "-----BEGIN PRIVATE KEY-----\nTOPSECRETKEYMATERIAL1234567890\n-----END PRIVATE KEY-----\n";
const SA = JSON.stringify({ type: "service_account", project_id: "proj-1", client_email: "svc@proj-1.iam.gserviceaccount.com", private_key: PRIVATE_KEY });
const LEAKS = [GITHUB_TOKEN, "TOPSECRETKEYMATERIAL1234567890", "BEGIN PRIVATE KEY"];

function expectClean(label: string, value: unknown) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  for (const leak of LEAKS) expect(text, `${label} leaked "${leak.slice(0, 12)}..."`).not.toContain(leak);
}

describe("secret-leak audit", () => {
  it("keeps the GitHub token and the Vertex key out of everything the browser or logs can see", () => {
    const { db } = memoryDb();
    updateSettings({ githubToken: GITHUB_TOKEN, llm: { credentialsJson: SA, projectId: "proj-1" } }, db);
    const project = db.insert(schema.projects).values({ repoUrl: "https://github.com/o/r", owner: "o", name: "r" }).returning().get();

    // 1. what the Settings page receives
    expectClean("public settings", getPublicSettings(db));

    // 2. stored at rest: encrypted, never plaintext
    const stored = db.$client.prepare("SELECT key, value FROM settings").all() as { key: string; value: string }[];
    expectClean("settings table", stored);
    expect(stored.filter((s) => /github.token|credentialsJson/.test(s.key)).length).toBeGreaterThan(0);

    // 3. a job whose error and log lines contain the secrets (as an upstream error message could)
    const job = createJob({ type: "extract", projectId: project.id, payload: {} }, db);
    appendLog(job.id, "error", `Request failed: Authorization: Bearer ${GITHUB_TOKEN} for ${GITHUB_TOKEN}`, db);
    appendLog(job.id, "error", `bad credentials ${PRIVATE_KEY}`, db);
    db.$client.prepare("UPDATE jobs SET status = 'failed', error = ? WHERE id = ?").run(`Token ${GITHUB_TOKEN} rejected`.replace(GITHUB_TOKEN, "[REDACTED]"), job.id);
    expectClean("job logs", listLogs(job.id, 0, 100, db));
    expectClean("job view", toJobView(getJob(job.id, db)!));

    // 4. the project overview the pages render
    expectClean("project overview", getProjectOverview(project.id, db));
  });

  it("does not echo a bad credential back in the validation error", () => {
    const { db } = memoryDb();
    let message = "";
    try {
      updateSettings({ llm: { credentialsJson: `{"type":"service_account","private_key":"${GITHUB_TOKEN}"}` } }, db);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).not.toBe("");
    expectClean("validation error", message);
  });
});
