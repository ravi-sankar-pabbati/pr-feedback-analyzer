import type { Db } from "../db";
import { ApiError } from "../errors";
import { getPublicSettings, getSetting, setSetting } from "../settings";
import { TARGETS, ratingSummary, results } from "./service";

export type CriterionStatus = "pass" | "fail" | "pending";

export interface Criterion {
  id: string;
  title: string;
  target: string;
  /** What the app measured, in words (empty when only a person can judge). */
  measured: string;
  /** The app's own verdict, or "pending" when it cannot decide alone. */
  autoStatus: CriterionStatus;
  /** The verdict in force: the person's, if they recorded one, else the app's. */
  status: CriterionStatus;
  note: string;
  recordedBy: "measured" | "person";
  /** True when only a person can answer (the app can only show evidence). */
  needsPerson: boolean;
}

const pct = (n: number | null) => (n === null ? "-" : `${(n * 100).toFixed(0)}%`);
const key = (projectId: number, id: string) => `acceptance.${projectId}.${id}`;

interface Saved {
  status: CriterionStatus;
  note: string;
}

function saved(db: Db, projectId: number, id: string): Saved | null {
  const raw = getSetting(key(projectId, id), db);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Saved;
  } catch {
    return null;
  }
}

export const CRITERION_IDS = ["1", "1b", "2", "3", "4", "5", "6", "7", "8", "9", "10"] as const;

/** Record a person's verdict and note for a criterion. `status: "pending"` with an empty note clears it. */
export function recordCriterion(db: Db, projectId: number, id: string, status: CriterionStatus, note: string): void {
  if (!(CRITERION_IDS as readonly string[]).includes(id)) throw new ApiError("unknown_criterion", "Unknown acceptance criterion.", 400);
  if (!["pass", "fail", "pending"].includes(status)) throw new ApiError("invalid_status", "Status must be pass, fail or pending.", 400);
  setSetting(key(projectId, id), JSON.stringify({ status, note: note.trim().slice(0, 2000) } satisfies Saved), db);
}

function jobStats(db: Db, projectId: number) {
  const rows = db.$client
    .prepare("SELECT type, status, started_at AS s, finished_at AS f FROM jobs WHERE project_id = ? AND type IN ('extract','filter','taxonomy','classify','cluster','generate') ORDER BY id")
    .all(projectId) as { type: string; status: string; s: string | null; f: string | null }[];
  const done = new Set(rows.filter((r) => r.status === "done").map((r) => r.type));
  // Latest finished job of each type, so re-runs are not double counted.
  const latest = new Map<string, number>();
  for (const r of rows) if (r.status === "done" && r.s && r.f) latest.set(r.type, new Date(r.f).getTime() - new Date(r.s).getTime());
  const seconds = [...latest.values()].reduce((a, b) => a + Math.max(0, b), 0) / 1000;
  return { done, seconds };
}

/** Build the report of the ten acceptance criteria (PRD section 9): what is measured here, plus space for human verdicts. */
export function acceptanceReport(db: Db, projectId: number): { criteria: Criterion[]; summary: { pass: number; fail: number; pending: number; total: number } } {
  const raw = db.$client;
  const project = raw.prepare("SELECT auth_mode AS authMode FROM projects WHERE id = ?").get(projectId) as { authMode: string } | undefined;
  if (!project) throw new ApiError("not_found", "Project not found.", 404);
  const prs = (raw.prepare("SELECT COUNT(*) AS n FROM prs WHERE project_id = ?").get(projectId) as { n: number }).n;
  const comments = (raw.prepare("SELECT COUNT(*) AS n FROM comments WHERE project_id = ?").get(projectId) as { n: number }).n;
  const dupes = (raw.prepare("SELECT COUNT(*) AS n FROM (SELECT 1 FROM comments WHERE project_id = ? GROUP BY type, github_id HAVING COUNT(*) > 1)").get(projectId) as { n: number }).n;
  const clusters = (raw.prepare("SELECT COUNT(*) AS n FROM clusters WHERE project_id = ?").get(projectId) as { n: number }).n;
  const files = (raw.prepare("SELECT COUNT(DISTINCT kind || slug) AS n FROM artifacts WHERE project_id = ?").get(projectId) as { n: number }).n;
  const { done, seconds } = jobStats(db, projectId);
  const settings = getPublicSettings(db);
  const spent = (raw.prepare("SELECT COALESCE(SUM(cost_usd), 0) AS s FROM llm_calls WHERE project_id = ?").get(projectId) as { s: number }).s;
  const cat = results(db, projectId, "category");
  const bot = results(db, projectId, "bot");
  const rate = ratingSummary(db, projectId);

  type Auto = { measured: string; auto: CriterionStatus; needsPerson?: boolean };
  const def: Record<string, { title: string; target: string; auto: Auto }> = {
    "1": {
      title: "Anonymous mode: import of PRs, review comments and issue comments completes by itself, pausing and resuming when the quota runs out",
      target: "Pass (public repo, about 300 PRs)",
      auto: done.has("extract")
        ? { measured: `Import finished: ${prs.toLocaleString()} PRs and ${comments.toLocaleString()} comments (${project.authMode} mode).`, auto: "pass" }
        : { measured: "No finished import yet.", auto: "pending" },
    },
    "1b": { title: "Token mode: import of 500+ PRs including reviews and PR size", target: "Pass (only if a token is available)", auto: { measured: project.authMode === "token" ? `Token mode project with ${prs.toLocaleString()} PRs.` : "This project used anonymous mode; record the result by hand if you test with a token.", auto: "pending", needsPerson: true } },
    "2": { title: "Re-running the import creates zero duplicate rows", target: "Pass", auto: { measured: `${dupes} duplicate comment rows found among ${comments.toLocaleString()}; the database enforces uniqueness per project, type and GitHub id.`, auto: dupes === 0 && comments > 0 ? "pass" : comments === 0 ? "pending" : "fail" } },
    "3": {
      title: "Classification agrees with a human-labelled sample of 100 comments",
      target: `At least ${pct(TARGETS.agreement)}`,
      auto: cat.counted === 0 ? { measured: "No labelled validation sample yet (Validation page).", auto: "pending" } : { measured: `${cat.agreed} of ${cat.counted} agree (${pct(cat.agreement)}; 95% range ${pct(cat.interval?.low ?? null)} to ${pct(cat.interval?.high ?? null)})${cat.counted < 100 ? `. Only ${cat.counted} labelled so far, so this is not the full 100.` : ""}`, auto: cat.counted < 100 ? "pending" : cat.meetsTarget ? "pass" : "fail" },
    },
    "4": {
      title: "Bot and AI detection precision on a manual sample",
      target: `At least ${pct(TARGETS.botPrecision)}`,
      auto: bot.counted === 0 ? { measured: "No bot-check sample labelled yet (Validation page).", auto: "pending" } : { measured: `${bot.agreed} of ${bot.counted} flagged comments really were AI/bot (${pct(bot.agreement)}; 95% range ${pct(bot.interval?.low ?? null)} to ${pct(bot.interval?.high ?? null)}).`, auto: bot.counted < 30 ? "pending" : bot.meetsTarget ? "pass" : "fail" },
    },
    "5": { title: "At least 5 repeated-mistake groups, each validated as real by a reviewer", target: `At least ${TARGETS.minClusters} groups, confirmed`, auto: { measured: `${clusters} groups found. A person must read them and confirm they are real; record that below.`, auto: clusters >= TARGETS.minClusters ? "pending" : clusters === 0 ? "pending" : "fail", needsPerson: true } },
    "6": {
      title: 'Generated skill files rated "usable with minor edits" by 2 or more reviewers',
      target: `At least ${pct(TARGETS.usableShare)} of files`,
      auto: rate.totalSkills === 0 ? { measured: "No skill files generated yet.", auto: "pending" } : { measured: `${rate.passing} of ${rate.totalSkills} skill files passed (${pct(rate.usableShare)}); ${rate.assessed} have ${TARGETS.minReviewers}+ reviewers; reviewers so far: ${rate.reviewerNames.join(", ") || "none"}.`, auto: rate.assessed < rate.totalSkills ? "pending" : rate.meetsTarget ? "pass" : "fail" },
    },
    "7": {
      title: "End-to-end run (import to reports) takes under 2 hours and stays under the LLM cost cap",
      target: `Under 2 hours and under $${settings.budgetCapUsd.toFixed(2)}`,
      auto: done.has("generate") ? { measured: `Pipeline job time about ${(seconds / 60).toFixed(0)} min (excluding time spent waiting on you); LLM spend $${spent.toFixed(2)} of a $${settings.budgetCapUsd.toFixed(2)} cap. ${prs.toLocaleString()} PRs (the target is a 500-PR repo).`, auto: seconds < 7200 && spent <= settings.budgetCapUsd ? "pass" : "fail" } : { measured: "The whole pipeline has not been run yet.", auto: "pending" },
    },
    "8": { title: "Every workflow (import, taxonomy, classify, cluster, generate, download) completed from the UI", target: "Pass", auto: { measured: `Finished jobs: ${["extract", "filter", "taxonomy", "classify", "cluster", "generate"].map((t) => `${t} ${done.has(t) ? "yes" : "no"}`).join(", ")}; ${files} generated files. The app cannot tell whether a step was started from the UI or by a script.`, auto: "pending", needsPerson: true } },
    "9": { title: "A new user gets from a repo URL to the dashboard following the README alone", target: "Pass", auto: { measured: "Needs someone who has not seen the app to try it with the README.", auto: "pending", needsPerson: true } },
    "10": { title: "Refreshing the browser during a running job loses no progress and shows the right status", target: "Pass", auto: { measured: "Jobs are stored in the database and the page reconnects to the live stream; confirm by refreshing during a run.", auto: "pending", needsPerson: true } },
  };

  const criteria: Criterion[] = CRITERION_IDS.map((id) => {
    const d = def[id];
    const mine = saved(db, projectId, id);
    const personal = mine && (mine.status !== "pending" || mine.note) ? mine : null;
    return {
      id,
      title: d.title,
      target: d.target,
      measured: d.auto.measured,
      autoStatus: d.auto.auto,
      status: personal && personal.status !== "pending" ? personal.status : d.auto.auto,
      note: personal?.note ?? "",
      recordedBy: personal && personal.status !== "pending" ? "person" : "measured",
      needsPerson: d.auto.needsPerson ?? false,
    };
  });
  return { criteria, summary: { pass: criteria.filter((c) => c.status === "pass").length, fail: criteria.filter((c) => c.status === "fail").length, pending: criteria.filter((c) => c.status === "pending").length, total: criteria.length } };
}

export function acceptanceMarkdown(db: Db, projectId: number, repo: string): string {
  const { criteria, summary } = acceptanceReport(db, projectId);
  const mark = { pass: "PASS", fail: "FAIL", pending: "not yet decided" } as const;
  const L = [`# Acceptance results: ${repo}`, "", `Generated ${new Date().toISOString().slice(0, 10)}. ${summary.pass} pass, ${summary.fail} fail, ${summary.pending} not yet decided (of ${summary.total}).`, "", "| # | Criterion | Target | Result | Evidence |", "|---|---|---|---|---|"];
  const cell = (s: string) => s.replace(/\s+/g, " ").replace(/\|/g, "\\|");
  for (const c of criteria) L.push(`| ${c.id} | ${cell(c.title)} | ${cell(c.target)} | **${mark[c.status]}**${c.recordedBy === "person" ? " (recorded by a person)" : ""} | ${cell(c.measured)}${c.note ? ` Note: ${cell(c.note)}` : ""} |`);
  return L.join("\n") + "\n";
}
