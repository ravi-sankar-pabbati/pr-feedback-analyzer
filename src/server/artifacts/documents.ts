import { z } from "zod";
import type { Db } from "../db";
import { formatHours } from "../../lib/utils";
import { listClusters, type ClusterSummary } from "../cluster/queries";
import { dashboard } from "../metrics/queries";
import { anonymize } from "./evidence";

export const CHECKLIST_PROMPT_VERSION = "checklist@v1";
export const REPORT_PROMPT_VERSION = "report@v1";
export const CHECKLIST_MAX_ITEMS = 25;

const plural = (n: number, word: string) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const cell = (s: string) => oneLine(s).replace(/\|/g, "\\|");

// ------------------------------------------------------------------------------ checklist

export const checklistSchema = z.object({
  items: z.array(z.object({ id: z.number().int(), check: z.string().min(8).max(200) })),
});

/** The repeated mistakes that become checklist items: most frequent first. */
export function checklistClusters(db: Db, projectId: number): ClusterSummary[] {
  return listClusters(db, projectId, { sort: "comments", limit: CHECKLIST_MAX_ITEMS });
}

export function buildChecklistPrompt(clusters: ClusterSummary[]): { system: string; prompt: string } {
  const system = [
    "You turn recurring code review findings into checklist items that a developer can tick off before asking for review.",
    "Each item is one plain-language check, phrased so the answer is clearly yes or no, and specific enough to act on.",
  ].join(" ");
  const prompt = [
    "For each numbered finding write one check: a single sentence of at most 25 words, starting with a verb or a question word, with no names and no numbers.",
    "Return one item per finding, using the same id.",
    "",
    clusters.map((c) => `[finding ${c.id}] (${c.category}) ${c.title}${c.description ? `: ${c.description}` : ""}`).join("\n"),
  ].join("\n");
  return { system, prompt };
}

/** The ranked checklist. Wording comes from the model (or the group title if it failed); ranks and evidence numbers come from SQL. */
export function renderChecklist(clusters: ClusterSummary[], checks: Map<number, string>, repo: string): string {
  const lines = [
    "# Review checklist",
    "",
    `Things reviewers of ${repo} keep raising, most frequent first. Each line shows how often it was flagged in the review history.`,
    "",
  ];
  clusters.forEach((c, i) => {
    const check = oneLine(checks.get(c.id) ?? c.title);
    lines.push(`${i + 1}. [ ] **${check}**  `, `   _${c.category}_ · flagged ${plural(c.comments, "time")} across ${plural(c.prs, "PR")}`);
  });
  if (!clusters.length) lines.push("_No repeated mistakes were found, so there is nothing to rank yet._");
  return lines.join("\n") + "\n";
}

// ------------------------------------------------------------------------------ report

export const narrativeSchema = z.object({ summary: z.string().min(40).max(1200) });

export interface ReportData {
  repo: string;
  generatedOn: string;
  counts: ReturnType<typeof dashboard>["counts"];
  categories: ReturnType<typeof dashboard>["categories"];
  botAuthors: ReturnType<typeof dashboard>["botAuthors"];
  areas: ReturnType<typeof dashboard>["areas"];
  velocity: ReturnType<typeof dashboard>["velocity"];
  clusters: ClusterSummary[];
  unclear: number;
  corrections: number;
}

export function loadReportData(db: Db, projectId: number, repo: string, now = new Date()): ReportData {
  const d = dashboard({ projectId, excludeBotPrs: true }, db);
  const unclear = db.$client
    .prepare(
      `SELECT COUNT(*) AS n FROM comments c JOIN comment_analysis a ON a.comment_id = c.id LEFT JOIN manual_labels m ON m.comment_id = c.id
       WHERE c.project_id = ? AND a.is_substantive = 1 AND COALESCE(m.category, a.category) = 'Unclear'`,
    )
    .get(projectId) as { n: number };
  const corrections = db.$client.prepare("SELECT COUNT(*) AS n FROM manual_labels WHERE project_id = ? AND category IS NOT NULL").get(projectId) as { n: number };
  return {
    repo,
    generatedOn: now.toISOString().slice(0, 10),
    counts: d.counts,
    categories: d.categories,
    botAuthors: d.botAuthors,
    areas: d.areas,
    velocity: d.velocity,
    clusters: listClusters(db, projectId, { limit: 10 }),
    unclear: unclear.n,
    corrections: corrections.n,
  };
}

export function buildNarrativePrompt(r: ReportData): { system: string; prompt: string } {
  const top = r.categories.rows.slice(0, 5).map((c) => `${c.category}: ${c.total}`).join("; ");
  const mistakes = r.clusters.slice(0, 5).map((c) => `${c.title} (${c.comments} comments, ${c.prs} PRs)`).join("; ");
  return {
    system: "You write the short opening summary of a code review analysis report for an engineering lead. Plain, factual, no hype. Use only the figures given; do not add numbers.",
    prompt: [
      `Repository: ${r.repo}`,
      `Review comments analysed: ${r.counts.total} across ${r.counts.prsWithComments} pull requests; ${r.counts.bot} (${r.counts.aiSharePct?.toFixed(0) ?? "?"}%) came from AI reviewers.`,
      `Largest feedback categories: ${top}`,
      mistakes ? `Most repeated mistakes: ${mistakes}` : "",
      "",
      "Write 3 to 5 sentences: what reviewers mostly talk about, how much of the feedback is AI-generated, and what recurs most. Do not use bullet points.",
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

const duration = (m: { value: { medianHours: number; count: number } | null }) => (m.value ? `${formatHours(m.value.medianHours)} (${plural(m.value.count, "PR")})` : "not available");

/** Markdown report assembled from SQL metrics and cluster data. The model may add one short summary paragraph, nothing else. */
export function renderReport(r: ReportData, narrative: string | null): string {
  const L: string[] = [`# PR feedback report: ${r.repo}`, "", `Generated ${r.generatedOn}.`, ""];
  if (narrative) L.push("## Summary", anonymize(narrative.trim()), "");

  L.push("## Overview");
  L.push(`- Review comments analysed: **${r.counts.total.toLocaleString("en-US")}** across ${plural(r.counts.prsWithComments, "pull request")}`);
  L.push(`- From people: **${r.counts.human.toLocaleString("en-US")}**; from AI reviewers and bots: **${r.counts.bot.toLocaleString("en-US")}**${r.counts.aiSharePct === null ? "" : ` (${r.counts.aiSharePct.toFixed(1)}% AI share)`}`);
  L.push("");

  L.push("## Feedback by category", "", "| Category | Comments | By people | By AI | AI share |", "|---|---:|---:|---:|---:|");
  for (const c of r.categories.rows) L.push(`| ${cell(c.category)} | ${c.total} | ${c.human} | ${c.bot} | ${c.aiSharePct.toFixed(0)}% |`);
  if (!r.categories.rows.length) L.push("| _Not classified yet_ | | | | |");
  L.push("");

  L.push("## Top repeated mistakes", "");
  if (r.clusters.length) {
    L.push("| Mistake | Category | Comments | PRs |", "|---|---|---:|---:|");
    for (const c of r.clusters) L.push(`| ${cell(c.title)} | ${cell(c.category)} | ${c.comments} | ${c.prs} |`);
  } else {
    L.push("_No repeated mistakes found yet._");
  }
  L.push("");

  if (r.areas.length) {
    L.push("## Where feedback lands", "", "| Path | Comments | By AI |", "|---|---:|---:|");
    for (const a of r.areas.slice(0, 8)) L.push(`| \`${a.area}\` | ${a.total} | ${a.bot} |`);
    L.push("");
  }
  if (r.botAuthors.length) {
    L.push("## Most active AI reviewers", "", ...r.botAuthors.slice(0, 5).map((b) => `- ${b.author}: ${plural(b.count, "comment")}`), "");
  }

  const v = r.velocity;
  L.push("## Velocity", "");
  L.push(`- Pull requests: ${v.prs.total} (${v.prs.merged} merged, ${v.prs.open} open, ${v.prs.closedUnmerged} closed unmerged)`);
  L.push(`- Median time to merge: ${duration(v.timeToCloseMerged)}${v.timeToCloseMerged.quality === "approximate" ? " (approximate)" : ""}`);
  L.push(`- Median time to first review comment: ${duration(v.timeToFirstReview)}${v.timeToFirstReview.quality === "approximate" ? " (approximate)" : ""}`);
  L.push("");

  L.push("## About these numbers", "");
  L.push("- Only comments kept by the noise filter are counted; thanks, approvals and bot boilerplate are excluded.");
  L.push(`- Categories were assigned by an AI model${r.corrections ? `; ${plural(r.corrections, "label")} corrected by hand` : ""}. ${plural(r.unclear, "comment")} could not be placed and are filed as Unclear.`);
  L.push("- Repeated mistakes are groups of similar comments from several pull requests; a bot posting one comment on many lines counts each post.");
  return L.join("\n") + "\n";
}

// ------------------------------------------------------------------------------ CSV

const csv = (v: unknown): string => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const table = (headers: string[], rows: unknown[][]) => [headers.join(","), ...rows.map((r) => r.map(csv).join(","))].join("\n") + "\n";

export function categoriesCsv(r: ReportData): string {
  return table(["category", "comments", "by_people", "by_ai", "ai_share_pct"], r.categories.rows.map((c) => [c.category, c.total, c.human, c.bot, c.aiSharePct.toFixed(1)]));
}

export function clustersCsv(clusters: ClusterSummary[]): string {
  return table(["title", "category", "comments", "prs", "by_people", "by_ai"], clusters.map((c) => [c.title, c.category, c.comments, c.prs, c.humanComments, c.aiComments]));
}
