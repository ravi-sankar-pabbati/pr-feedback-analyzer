import { eq } from "drizzle-orm";
import { getDb, schema, type Db } from "../db";
import { ApiError } from "../errors";
import { createJob, listJobs } from "../jobs/repo";
import type { JobRow } from "../jobs/types";
import { getPublicSettings } from "../settings";
import { cleanSnippet } from "../text";
import { classifyBot, normalizeLogin, type BotConfig } from "./bots";
import {
  compileCustom,
  evaluateNoise,
  ruleLabel,
  type CommentFacts,
  type CustomRule,
  type NoiseConfig,
} from "./rules";

export interface FilterConfig {
  bot: BotConfig;
  noise: NoiseConfig;
}

/** Current bot patterns, allow-list, custom noise rules and built-in toggles from Settings. */
export function loadFilterConfig(db: Db = getDb()): FilterConfig {
  const s = getPublicSettings(db);
  return {
    bot: { patterns: s.botPatterns, allowList: s.botAllowList },
    noise: { disabledBuiltins: new Set(s.noiseBuiltinDisabled), custom: s.noiseRules },
  };
}

interface CommentRow {
  id: number;
  author: string | null;
  author_type: string | null;
  type: CommentFacts["type"];
  body: string | null;
  path: string | null;
  self: number;
}

function knownBotLogins(db: Db, where: string, args: unknown[], bot: BotConfig): Set<string> {
  const rows = db.$client.prepare(`SELECT DISTINCT author, author_type FROM comments ${where}`).all(...args) as {
    author: string | null;
    author_type: string | null;
  }[];
  const out = new Set<string>();
  for (const r of rows) if (r.author && classifyBot(r.author, r.author_type, bot).isBot) out.add(normalizeLogin(r.author));
  return out;
}

export interface FilterRunResult {
  processed: number;
  substantive: number;
  noise: number;
  bots: number;
}

/**
 * Evaluate every comment of a project and write is_substantive / noise_rule / is_ai_generated to comment_analysis.
 * Idempotent, and it never touches classification columns. A user's "include anyway" decision (substantive_override) is kept.
 */
export function runFilter(
  db: Db,
  projectId: number,
  hooks: { onProgress?: (done: number, total: number) => void; chunkSize?: number } = {},
): FilterRunResult {
  const cfg = loadFilterConfig(db);
  const compiled = compileCustom(cfg.noise.custom);
  const chunk = hooks.chunkSize ?? 2000;
  const client = db.$client;

  const total = (client.prepare("SELECT COUNT(*) AS n FROM comments WHERE project_id = ?").get(projectId) as { n: number }).n;
  const env = { knownBots: knownBotLogins(db, "WHERE project_id = ?", [projectId], cfg.bot) };

  const select = client.prepare(
    "SELECT c.id, c.author, c.author_type, c.type, c.body, c.path, (c.author IS NOT NULL AND c.author = p.author) AS self FROM comments c JOIN prs p ON p.id = c.pr_id WHERE c.project_id = ? AND c.id > ? ORDER BY c.id LIMIT ?",
  );
  const upsert = client.prepare(`
    INSERT INTO comment_analysis (comment_id, project_id, is_substantive, noise_rule, is_ai_generated)
    VALUES (@id, @projectId, @substantive, @rule, @bot)
    ON CONFLICT(comment_id) DO UPDATE SET
      is_substantive = COALESCE(comment_analysis.substantive_override, excluded.is_substantive),
      noise_rule = excluded.noise_rule,
      is_ai_generated = excluded.is_ai_generated`);

  const result: FilterRunResult = { processed: 0, substantive: 0, noise: 0, bots: 0 };
  let lastId = 0;
  for (;;) {
    const rows = select.all(projectId, lastId, chunk) as CommentRow[];
    if (!rows.length) break;
    client.transaction(() => {
      for (const r of rows) {
        const isBot = classifyBot(r.author, r.author_type, cfg.bot).isBot;
        const verdict = evaluateNoise({ type: r.type, author: r.author, isBot, body: r.body, path: r.path, isPrAuthor: r.self === 1 }, env, cfg.noise, compiled);
        upsert.run({ id: r.id, projectId, substantive: verdict.substantive ? 1 : 0, rule: verdict.ruleId, bot: isBot ? 1 : 0 });
        result.processed++;
        if (isBot) result.bots++;
        if (verdict.substantive) result.substantive++;
        else result.noise++;
      }
    })();
    lastId = rows[rows.length - 1].id;
    hooks.onProgress?.(result.processed, total);
  }
  return result;
}

// ------------------------------------------------------------------------------ summary

export interface RuleCount {
  ruleId: string;
  label: string;
  count: number;
}
export interface BotAccountRow {
  author: string;
  total: number;
  kept: number;
  excluded: number;
}
export interface FilterSummary {
  totalComments: number;
  /** Comments that have been through the filter at least once. */
  filtered: number;
  /** Comments added since the last run (e.g. by a sync); re-run the filter to include them. */
  unfiltered: number;
  substantive: number;
  noise: number;
  /** Comments written by bots/AI (kept or not). */
  bot: number;
  botKept: number;
  humanKept: number;
  /** Comments the user chose to keep or drop against the rules. */
  overridden: number;
  byRule: RuleCount[];
  bots: BotAccountRow[];
}

export function getFilterSummary(db: Db, projectId: number): FilterSummary {
  const custom: CustomRule[] = getPublicSettings(db).noiseRules;
  const c = db.$client;
  const totals = c
    .prepare(
      `SELECT COUNT(*) AS total, COUNT(a.comment_id) AS filtered,
         COALESCE(SUM(a.is_substantive = 1), 0) AS substantive, COALESCE(SUM(a.is_substantive = 0), 0) AS noise,
         COALESCE(SUM(a.is_ai_generated = 1), 0) AS bot,
         COALESCE(SUM(a.is_ai_generated = 1 AND a.is_substantive = 1), 0) AS bot_kept,
         COALESCE(SUM(COALESCE(a.is_ai_generated, 0) = 0 AND a.is_substantive = 1), 0) AS human_kept,
         COALESCE(SUM(a.substantive_override IS NOT NULL), 0) AS overridden
       FROM comments c LEFT JOIN comment_analysis a ON a.comment_id = c.id WHERE c.project_id = ?`,
    )
    .get(projectId) as Record<string, number>;

  const byRule = (
    c
      .prepare(
        `SELECT noise_rule AS rule, COUNT(*) AS n FROM comment_analysis
         WHERE project_id = ? AND is_substantive = 0 AND noise_rule IS NOT NULL GROUP BY noise_rule ORDER BY n DESC`,
      )
      .all(projectId) as { rule: string; n: number }[]
  ).map((r) => ({ ruleId: r.rule, label: ruleLabel(r.rule, custom), count: r.n }));

  const bots = c
    .prepare(
      `SELECT c.author AS author, COUNT(*) AS total, SUM(a.is_substantive = 1) AS kept, SUM(a.is_substantive = 0) AS excluded
       FROM comments c JOIN comment_analysis a ON a.comment_id = c.id
       WHERE c.project_id = ? AND a.is_ai_generated = 1 AND c.author IS NOT NULL
       GROUP BY c.author ORDER BY total DESC LIMIT 15`,
    )
    .all(projectId) as { author: string; total: number; kept: number; excluded: number }[];

  return {
    totalComments: totals.total,
    filtered: totals.filtered,
    unfiltered: totals.total - totals.filtered,
    substantive: totals.substantive,
    noise: totals.noise,
    bot: totals.bot,
    botKept: totals.bot_kept,
    humanKept: totals.human_kept,
    overridden: totals.overridden,
    byRule,
    bots,
  };
}

// ------------------------------------------------------------------------------ samples + overrides

export interface ExcludedComment {
  id: number;
  author: string | null;
  isBot: boolean;
  type: string;
  path: string | null;
  snippet: string;
  htmlUrl: string | null;
  ruleId: string | null;
  ruleLabel: string | null;
  /** 1 = user keeps it despite the rules, 0 = user dropped it, null = follows the rules. */
  override: number | null;
}

export type ExcludedView = "excluded" | "overridden";

export function listExcluded(
  db: Db,
  projectId: number,
  opts: { view?: ExcludedView; ruleId?: string | null; page?: number; pageSize?: number } = {},
): { rows: ExcludedComment[]; total: number; page: number; pageSize: number } {
  const custom = getPublicSettings(db).noiseRules;
  const page = Math.max(1, opts.page ?? 1);
  const pageSize = Math.min(Math.max(opts.pageSize ?? 20, 1), 100);
  const conds = ["c.project_id = @projectId", opts.view === "overridden" ? "a.substantive_override IS NOT NULL" : "a.is_substantive = 0"];
  const params: Record<string, unknown> = { projectId };
  if (opts.ruleId) {
    conds.push("a.noise_rule = @rule");
    params.rule = opts.ruleId;
  }
  const where = conds.join(" AND ");
  const total = (db.$client.prepare(`SELECT COUNT(*) AS n FROM comments c JOIN comment_analysis a ON a.comment_id = c.id WHERE ${where}`).get(params) as { n: number }).n;
  const rows = db.$client
    .prepare(
      `SELECT c.id, c.author, a.is_ai_generated AS bot, c.type, c.path, c.body AS snippet, c.html_url,
              a.noise_rule AS rule, a.substantive_override AS ov
       FROM comments c JOIN comment_analysis a ON a.comment_id = c.id
       WHERE ${where} ORDER BY c.id DESC LIMIT @limit OFFSET @offset`,
    )
    .all({ ...params, limit: pageSize, offset: (page - 1) * pageSize }) as {
    id: number; author: string | null; bot: number | null; type: string; path: string | null;
    snippet: string | null; html_url: string | null; rule: string | null; ov: number | null;
  }[];
  return {
    total,
    page,
    pageSize,
    rows: rows.map((r) => ({
      id: r.id,
      author: r.author,
      isBot: r.bot === 1,
      type: r.type,
      path: r.path,
      snippet: cleanSnippet(r.snippet ?? "", 500),
      htmlUrl: r.html_url,
      ruleId: r.rule,
      ruleLabel: r.rule ? ruleLabel(r.rule, custom) : null,
      override: r.ov,
    })),
  };
}

/** Keep (true), drop (false) or follow the rules again (null) for a single comment. Survives filter re-runs. */
export function setOverride(db: Db, projectId: number, commentId: number, include: boolean | null): void {
  const row = db.$client.prepare("SELECT 1 FROM comments WHERE id = ? AND project_id = ?").get(commentId, projectId);
  if (!row) throw new ApiError("comment_not_found", "That comment doesn't belong to this project.", 404);
  const analysis = db.$client.prepare("SELECT noise_rule FROM comment_analysis WHERE comment_id = ?").get(commentId) as
    | { noise_rule: string | null }
    | undefined;
  if (!analysis) throw new ApiError("not_filtered", "Run the filter before changing individual comments.", 409);

  if (include === null) {
    db.$client
      .prepare("UPDATE comment_analysis SET substantive_override = NULL, is_substantive = CASE WHEN noise_rule IS NULL THEN 1 ELSE 0 END WHERE comment_id = ?")
      .run(commentId);
  } else {
    db.$client
      .prepare("UPDATE comment_analysis SET substantive_override = ?, is_substantive = ?, noise_rule = COALESCE(noise_rule, 'manual') WHERE comment_id = ?")
      .run(include ? 1 : 0, include ? 1 : 0, commentId);
  }
}

// ------------------------------------------------------------------------------ jobs + try-it

const ACTIVE = ["queued", "running", "paused"] as const;

export function startFilter(projectId: number, db: Db = getDb()): JobRow {
  const project = db.select({ id: schema.projects.id }).from(schema.projects).where(eq(schema.projects.id, projectId)).get();
  if (!project) throw new ApiError("project_not_found", "That project no longer exists.", 404);
  const active = listJobs({ projectId, statuses: [...ACTIVE], limit: 20 }, db);
  if (active.some((j) => j.type === "extract")) {
    throw new ApiError("import_in_progress", "Wait for the import to finish before filtering; new comments are still arriving.", 409);
  }
  if (active.some((j) => j.type === "filter")) {
    throw new ApiError("filter_in_progress", "The filter is already running for this project.", 409);
  }
  return createJob({ type: "filter", projectId }, db);
}

export function latestFilterJob(projectId: number, db: Db = getDb()): JobRow | undefined {
  return listJobs({ projectId, limit: 30 }, db).find((j) => j.type === "filter");
}

export interface TestInput {
  login?: string | null;
  authorType?: "User" | "Bot" | null;
  type?: CommentFacts["type"];
  body?: string;
  isPrAuthor?: boolean;
  custom?: CustomRule[];
  disabledBuiltins?: string[];
}
export interface TestResult {
  bot: ReturnType<typeof classifyBot>;
  noise: { substantive: boolean; ruleId: string | null; label: string | null };
}

/** "Try it" for the Settings page: run one hypothetical comment through the saved (or supplied) rules. */
export function testFilter(db: Db, input: TestInput): TestResult {
  const cfg = loadFilterConfig(db);
  const noiseCfg: NoiseConfig = {
    disabledBuiltins: new Set(input.disabledBuiltins ?? [...cfg.noise.disabledBuiltins]),
    custom: input.custom ?? cfg.noise.custom,
  };
  const bot = classifyBot(input.login ?? null, input.authorType ?? null, cfg.bot);
  const knownBots = knownBotLogins(db, "WHERE author_type = 'Bot'", [], cfg.bot);
  const verdict = evaluateNoise(
    { type: input.type ?? "review_comment", author: input.login ?? null, isBot: bot.isBot, body: input.body ?? "", isPrAuthor: input.isPrAuthor },
    { knownBots },
    noiseCfg,
  );
  return {
    bot,
    noise: { substantive: verdict.substantive, ruleId: verdict.ruleId, label: verdict.ruleId ? ruleLabel(verdict.ruleId, noiseCfg.custom) : null },
  };
}
