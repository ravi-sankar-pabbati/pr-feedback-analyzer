/**
 * End-to-end smoke test of the whole primary flow in a real browser, with no network and no credentials:
 *   settings -> add repository -> import -> filter -> taxonomy (discover, lock) -> classify -> cluster -> generate -> download.
 *
 * GitHub is replaced by an in-process fake HTTP server (GITHUB_API_URL) and Vertex AI by a deterministic fake (PRFA_FAKE_LLM=1).
 * The app runs against a throwaway SQLite file. Needs Microsoft Edge or Chrome installed (override with E2E_BROWSER_CHANNEL).
 *
 *   npm run test:e2e
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { unzipSync } from "fflate";
import { chromium, type Page } from "playwright-core";
import { FakeGithub, fakeClock } from "../src/server/github/__tests__/fake-github";

const ROOT = path.resolve(__dirname, "..");
const log = (m: string) => console.log(`[e2e] ${m}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ fake GitHub (acme/widgets)

const THEMES = [
  (n: number) => `Please handle the error from fetchUser${n % 3} here: add a try/catch and surface the failure to the caller instead of ignoring it.`,
  (n: number) => `This change needs a test: add a unit test with an assertion for the empty input case in module${n % 3} before merging.`,
  (n: number) => `Please rename the variable tmp${n % 3} to something clearer so the function is more readable for the next person.`,
];

function seedGithub(): FakeGithub {
  const gh = new FakeGithub(fakeClock("2026-01-01T00:00:00.000Z"), 5000, true);
  gh.addPrs(24);
  let id = 90_000;
  for (const pr of gh.prs) {
    for (let k = 0; k < 3; k++) {
      const created = new Date(new Date(pr.created_at).getTime() + (k + 1) * 60_000).toISOString();
      gh.reviewComments.push({
        id: id++,
        prNumber: pr.number,
        login: k === 2 ? "review-bot[bot]" : k === 1 ? "carol" : "bob",
        type: k === 2 ? "Bot" : "User",
        body: THEMES[(pr.number + k) % 3](pr.number + k),
        created_at: created,
        updated_at: created,
        path: `src/module${pr.number % 4}/file.ts`,
        line: 12,
        diff_hunk: "@@ -10,3 +10,4 @@\n const a = 1;\n+const b = await fetchUser();\n return b;",
      });
    }
  }
  return gh;
}

function startFakeGithub(gh: FakeGithub): Promise<{ server: Server; url: string }> {
  const server = createServer(async (req, res) => {
    const base = `http://${req.headers.host}`;
    const r = await gh.fetch(new URL(req.url ?? "/", base).toString(), { headers: req.headers as Record<string, string> });
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })));
}

// ------------------------------------------------------------------ app processes

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
}

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv, name: string): ChildProcess {
  const child = spawn(cmd, args, { cwd: ROOT, env, shell: true, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout?.on("data", (d) => process.env.E2E_VERBOSE && process.stdout.write(`[${name}] ${d}`));
  child.stderr?.on("data", (d) => process.env.E2E_VERBOSE && process.stderr.write(`[${name}] ${d}`));
  return child;
}

function kill(child: ChildProcess | undefined) {
  if (!child?.pid) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else {
    try {
      process.kill(-child.pid);
    } catch {
      child.kill();
    }
  }
}

async function waitFor<T>(what: string, fn: () => Promise<T | null | false | undefined>, timeoutMs = 120_000, everyMs = 1000): Promise<T> {
  const start = Date.now();
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      /* not ready yet */
    }
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await sleep(everyMs);
  }
}

// ------------------------------------------------------------------ the test

async function main() {
  const dir = mkdtempSync(path.join(tmpdir(), "prfa-e2e-"));
  const gh = seedGithub();
  const fake = await startFakeGithub(gh);
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_PATH: path.join(dir, "e2e.db"),
    APP_SECRET: "e2e-secret-not-for-production",
    GITHUB_API_URL: fake.url,
    PRFA_FAKE_LLM: "1",
    NEXT_TELEMETRY_DISABLED: "1",
    NEXT_DIST_DIR: ".next-e2e",
    PORT: String(port),
  };
  let web: ChildProcess | undefined;
  let worker: ChildProcess | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let failed = false;
  let page: Page | undefined;

  try {
    log(`fake GitHub at ${fake.url}, app at ${base}, data in ${dir}`);
    if (!process.env.E2E_DEV) {
      log("building the app (about a minute)...");
      const build = spawnSync("npx", ["next", "build"], { cwd: ROOT, env, shell: true, stdio: process.env.E2E_VERBOSE ? "inherit" : "ignore" });
      if (build.status !== 0) throw new Error("next build failed (run it with E2E_VERBOSE=1 to see why)");
    }
    web = run("npx", ["next", process.env.E2E_DEV ? "dev" : "start", "-p", String(port)], env, "web");
    worker = run("npx", ["tsx", "worker/index.ts"], env, "worker");
    await waitFor("the web app", async () => (await fetch(`${base}/api/projects`)).ok, 180_000, 1500);

    browser = await chromium.launch({ channel: process.env.E2E_BROWSER_CHANNEL ?? (process.platform === "win32" ? "msedge" : "chrome") });
    page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
    const problems: string[] = [];
    const pg = page;
    pg.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
    pg.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && problems.push(`console: ${m.text()}`));
    pg.setDefaultTimeout(30_000);

    const pipeline = async (id: number) => ((await (await fetch(`${base}/api/projects/${id}`)).json()) as { pipeline: { key: string; status: string; detail: string | null }[] }).pipeline;
    const stepStatus = async (id: number, key: string) => (await pipeline(id)).find((s) => s.key === key)?.status;
    const untilStep = (id: number, key: string, want: string, ms = 180_000) => waitFor(`${key} to be ${want}`, async () => (await stepStatus(id, key)) === want, ms, 1500);

    // 1. Settings
    log("settings");
    await pg.goto(`${base}/settings`, { waitUntil: "networkidle" });
    await pg.getByRole("heading", { name: /Settings/i }).first().waitFor();
    await pg.getByText(/LLM \(Gemini on Vertex AI\)/).waitFor();

    // 2. Add the repository
    log("add repository");
    await pg.goto(`${base}/projects`, { waitUntil: "networkidle" });
    await pg.getByPlaceholder("https://github.com/owner/repo").fill("https://github.com/acme/widgets");
    await pg.getByRole("button", { name: /Add repository/ }).click();
    await pg.waitForURL(/\/projects\/\d+/);
    const id = Number(/\/projects\/(\d+)/.exec(pg.url())![1]);

    // 3. Import (all time, so the fixture's 2025 dates are in range)
    log("import");
    await pg.goto(`${base}/projects/${id}/import`, { waitUntil: "networkidle" });
    await pg.locator("#range").selectOption("all");
    await pg.getByRole("button", { name: "Update estimate" }).click(); // the estimate is recomputed on request after the scope changes
    await pg.getByText(/24 PRs/).waitFor();
    await pg.getByRole("button", { name: /Start import/ }).click();
    await untilStep(id, "import", "done");

    // 4. Filter
    log("filter");
    await pg.goto(`${base}/projects/${id}/filter`, { waitUntil: "networkidle" });
    await pg.getByRole("button", { name: /Run filter/ }).click();
    await untilStep(id, "filter", "done");

    // 5. Taxonomy: discover, then lock
    log("taxonomy");
    await pg.goto(`${base}/projects/${id}/taxonomy`, { waitUntil: "networkidle" });
    await pg.getByRole("button", { name: /Confirm and discover/ }).click();
    await pg.getByRole("button", { name: /Lock taxonomy/ }).waitFor({ timeout: 120_000 });
    await pg.getByRole("button", { name: /Lock taxonomy/ }).click();
    await untilStep(id, "taxonomy", "done", 30_000);

    // 6. Classify
    log("classify");
    await pg.goto(`${base}/projects/${id}/classify`, { waitUntil: "networkidle" });
    await pg.getByRole("button", { name: /Confirm and classify/ }).click();
    await untilStep(id, "classify", "done");

    // 7. Cluster (the fixture repeats three themes, so groups must be found)
    log("cluster");
    await pg.goto(`${base}/projects/${id}/cluster`, { waitUntil: "networkidle" });
    await pg.getByRole("button", { name: /Confirm and group/ }).click();
    await untilStep(id, "cluster", "done");
    await pg.reload({ waitUntil: "networkidle" });
    await pg.getByRole("heading", { name: "Repeated mistakes" }).first().waitFor();

    // 8. Generate
    log("generate");
    await pg.goto(`${base}/projects/${id}/generate`, { waitUntil: "networkidle" });
    await pg.getByRole("button", { name: /Confirm and generate/ }).click();
    await untilStep(id, "generate", "done");

    // 9. Look at the results and download
    log("dashboard, explorer, artifacts, download");
    // The default window is "last 12 months", which excludes the fixture's 2025 dates: the page must say so and offer all time.
    await pg.goto(`${base}/projects/${id}/dashboard`, { waitUntil: "networkidle" });
    await pg.getByText("Nothing in this date range").waitFor();
    await pg.getByRole("button", { name: "Show all time" }).click();
    await pg.getByText("Top repeated mistakes").waitFor();
    await pg.goto(`${base}/projects/${id}/explorer`, { waitUntil: "networkidle" });
    await pg.locator("tbody tr").first().waitFor();
    await pg.goto(`${base}/projects/${id}/artifacts`, { waitUntil: "networkidle" });
    await pg.getByText(/Skill files \(\d+\)/).waitFor();

    const zipRes = await pg.request.get(`${base}/api/projects/${id}/artifacts/zip`);
    if (!zipRes.ok()) throw new Error(`ZIP download failed (${zipRes.status()})`);
    const names = Object.keys(unzipSync(new Uint8Array(await zipRes.body())));
    log(`ZIP contains: ${names.join(", ")}`);
    for (const need of ["CHECKLIST.md", "REPORT.md"]) if (!names.includes(need)) throw new Error(`ZIP is missing ${need}`);
    if (!names.some((n) => /^skills\/review-[a-z-]+\/SKILL\.md$/.test(n))) throw new Error("ZIP has no skill files");

    const clusters = ((await (await fetch(`${base}/api/projects/${id}/clusters`)).json()) as { clusters: unknown[] }).clusters;
    if (clusters.length < 1) throw new Error("No repeated mistakes were found");
    log(`${clusters.length} repeated mistakes, ${names.length} files in the ZIP`);

    await assertNoUnexpected(pg, problems);
    log("PASS");
  } catch (err) {
    failed = true;
    console.error(`[e2e] FAIL: ${(err as Error).message}`);
    if (page && process.env.E2E_SCREENSHOT) await page.screenshot({ path: process.env.E2E_SCREENSHOT, fullPage: true }).catch(() => undefined);
  } finally {
    await browser?.close().catch(() => undefined);
    kill(web);
    kill(worker);
    fake.server.close();
    await sleep(500);
    rmSync(dir, { recursive: true, force: true });
    rmSync(path.join(ROOT, ".next-e2e"), { recursive: true, force: true });
  }
  process.exit(failed ? 1 : 0);
}

async function assertNoUnexpected(_page: Page, problems: string[]) {
  if (problems.length) throw new Error(`The browser reported errors:\n${problems.join("\n")}`);
}

void main();
