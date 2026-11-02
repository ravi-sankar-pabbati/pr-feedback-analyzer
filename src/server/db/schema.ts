import { sql } from "drizzle-orm";
import {
  blob,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

// Timestamps are stored as ISO-8601 TEXT, matching the PRD data model.

export const projects = sqliteTable("projects", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  repoUrl: text("repo_url").notNull().unique(),
  owner: text("owner"),
  name: text("name"),
  createdAt: text("created_at").notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`),
  authMode: text("auth_mode", { enum: ["anonymous", "token"] }).notNull().default("anonymous"),
  isEnriched: integer("is_enriched").notNull().default(0),
  pipelineState: text("pipeline_state", { mode: "json" }).$type<Record<string, string>>(),
});

export const prs = sqliteTable(
  "prs",
  {
    id: integer("id").primaryKey(), // GitHub PR id
    projectId: integer("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    title: text("title"),
    author: text("author"),
    authorType: text("author_type"), // User | Bot
    state: text("state", { enum: ["open", "closed", "merged"] }),
    createdAt: text("created_at"),
    mergedAt: text("merged_at"),
    closedAt: text("closed_at"),
    firstReviewAt: text("first_review_at"), // approximated unless reviews are enriched
    additions: integer("additions"), // NULL until enriched
    deletions: integer("deletions"),
    changedFiles: integer("changed_files"),
    baseBranch: text("base_branch"),
    labels: text("labels", { mode: "json" }).$type<string[]>(),
  },
  (t) => [
    uniqueIndex("prs_project_number").on(t.projectId, t.number),
    index("prs_project_created").on(t.projectId, t.createdAt),
  ],
);

export const comments = sqliteTable(
  "comments",
  {
    // Internal id. GitHub issue comments, review comments, and reviews use separate id sequences
    // that can overlap, so the GitHub id is stored separately and is unique per (project, type).
    id: integer("id").primaryKey({ autoIncrement: true }),
    githubId: integer("github_id").notNull(),
    projectId: integer("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    prId: integer("pr_id").notNull().references(() => prs.id, { onDelete: "cascade" }),
    type: text("type", { enum: ["issue", "review_comment", "review"] }).notNull(),
    author: text("author"),
    authorType: text("author_type"), // User | Bot
    body: text("body"),
    createdAt: text("created_at"),
    updatedAt: text("updated_at"),
    path: text("path"),
    line: integer("line"),
    diffHunk: text("diff_hunk"),
    inReplyToId: integer("in_reply_to_id"),
    reviewState: text("review_state"), // APPROVED | CHANGES_REQUESTED | COMMENTED
    isResolved: integer("is_resolved"),
    htmlUrl: text("html_url"),
  },
  (t) => [
    uniqueIndex("comments_project_type_github").on(t.projectId, t.type, t.githubId),
    index("comments_pr").on(t.prId),
    index("comments_project_created").on(t.projectId, t.createdAt),
    index("comments_project_author").on(t.projectId, t.author),
  ],
);

export const commentAnalysis = sqliteTable(
  "comment_analysis",
  {
    commentId: integer("comment_id").primaryKey().references(() => comments.id, { onDelete: "cascade" }),
    projectId: integer("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    isSubstantive: integer("is_substantive"),
    noiseRule: text("noise_rule"), // which rule excluded the comment, if any
    // User decision that survives filter re-runs: 1 = keep this comment, 0 = drop it, NULL = follow the rules.
    substantiveOverride: integer("substantive_override"),
    category: text("category"),
    secondaryCategory: text("secondary_category"),
    severity: text("severity", { enum: ["low", "medium", "high"] }),
    isActionable: integer("is_actionable"),
    isAiGenerated: integer("is_ai_generated"),
    clusterId: integer("cluster_id"),
    summary: text("summary"),
    confidence: real("confidence"),
    model: text("model"),
    promptVersion: text("prompt_version"),
    /** Fingerprint of the locked taxonomy used for this label; a different taxonomy makes the label stale. */
    taxonomyHash: text("taxonomy_hash"),
    analyzedAt: text("analyzed_at"),
  },
  (t) => [
    index("analysis_project_category").on(t.projectId, t.category),
    index("analysis_cluster").on(t.clusterId),
  ],
);

/** Embedding of the text clustering used for a comment (its summary, else its body). Keyed by text hash so edits re-embed. */
export const commentEmbeddings = sqliteTable(
  "comment_embeddings",
  {
    commentId: integer("comment_id").primaryKey().references(() => comments.id, { onDelete: "cascade" }),
    projectId: integer("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    model: text("model").notNull(),
    textHash: text("text_hash").notNull(),
    /** Float32 array, little endian. */
    vector: blob("vector", { mode: "buffer" }).notNull(),
  },
  (t) => [index("comment_embeddings_project").on(t.projectId)],
);

/** A group of similar comments within one category: a mistake reviewers keep pointing out. Replaced wholesale on each run. */
export const clusters = sqliteTable(
  "clusters",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    category: text("category").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    representativeCommentId: integer("representative_comment_id"),
    occurrenceCount: integer("occurrence_count").notNull(),
    prCount: integer("pr_count").notNull(),
    createdAt: text("created_at").notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`),
  },
  (t) => [index("clusters_project").on(t.projectId)],
);

/**
 * Generated files. Append-only: every generation or save is a new `version` of (project, kind, slug), so nothing a user
 * edited is ever overwritten. The current content of a file is its highest version.
 */
export const artifacts = sqliteTable(
  "artifacts",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["skill", "checklist", "report"] }).notNull(),
    /** Skill: `review-<category>`. Checklist and report: `checklist` / `report`. */
    slug: text("slug").notNull(),
    version: integer("version").notNull(),
    content: text("content").notNull(),
    source: text("source", { enum: ["generated", "edited"] }).notNull(),
    promptVersion: text("prompt_version"),
    /** How many real comments the content was built from (shown as "Generated from N real comments"). */
    basedOnComments: integer("based_on_comments"),
    /** Validation problems found in the content; empty array when valid. */
    validation: text("validation", { mode: "json" }).$type<string[]>(),
    generatedAt: text("generated_at").notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`),
    editedAt: text("edited_at"),
  },
  (t) => [uniqueIndex("artifacts_version").on(t.projectId, t.kind, t.slug, t.version)],
);

/**
 * Blind accuracy checks (kept apart from `manual_labels` so a person's corrections cannot bias the measurement). A "batch" is
 * one random sample; the latest batch per (project, kind) is the one reported. `model_value` is the system's answer,
 * snapshotted when the sample is drawn and never shown to the person labelling.
 */
export const validationSamples = sqliteTable(
  "validation_samples",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["category", "bot"] }).notNull(),
    batch: integer("batch").notNull(),
    commentId: integer("comment_id").notNull().references(() => comments.id, { onDelete: "cascade" }),
    modelValue: text("model_value").notNull(),
    humanValue: text("human_value"),
    skipped: integer("skipped").notNull().default(0),
    sampledAt: text("sampled_at").notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`),
    labeledAt: text("labeled_at"),
  },
  (t) => [uniqueIndex("validation_unique").on(t.projectId, t.kind, t.batch, t.commentId), index("validation_batch").on(t.projectId, t.kind, t.batch)],
);

/** A reviewer's verdict on one generated skill file (acceptance criterion 6). One rating per reviewer per file. */
export const skillRatings = sqliteTable(
  "skill_ratings",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    reviewer: text("reviewer").notNull(),
    rating: text("rating", { enum: ["usable", "minor_edits", "unusable"] }).notNull(),
    notes: text("notes"),
    ratedAt: text("rated_at").notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`),
  },
  (t) => [uniqueIndex("skill_ratings_unique").on(t.projectId, t.slug, t.reviewer)],
);

export const syncState = sqliteTable("sync_state", {
  projectId: integer("project_id").primaryKey().references(() => projects.id, { onDelete: "cascade" }),
  lastSyncedAt: text("last_synced_at"),
  // Per-endpoint ETags and `since` cursors for incremental sync.
  etags: text("etags", { mode: "json" }).$type<Record<string, string>>(),
  // Pagination cursor so an interrupted import resumes without refetching.
  importCursor: text("import_cursor", { mode: "json" }).$type<{ endpoint: string; page: number } | null>(),
});

export const taxonomy = sqliteTable(
  "taxonomy",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id").references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    isLocked: integer("is_locked").notNull().default(0),
    /** The reserved "Unclear" bucket: always present, cannot be renamed, merged away or deleted. */
    isSystem: integer("is_system").notNull().default(0),
    position: integer("position").notNull().default(0),
    source: text("source", { enum: ["llm", "user"] }).notNull().default("user"),
  },
  (t) => [uniqueIndex("taxonomy_project_name").on(t.projectId, t.name)],
);

/** Which sampled comments the discovery step placed in each proposed category (shown as examples in the editor). */
export const taxonomySamples = sqliteTable(
  "taxonomy_samples",
  {
    taxonomyId: integer("taxonomy_id").notNull().references(() => taxonomy.id, { onDelete: "cascade" }),
    commentId: integer("comment_id").notNull().references(() => comments.id, { onDelete: "cascade" }),
    projectId: integer("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    confidence: real("confidence"),
  },
  (t) => [primaryKey({ columns: [t.taxonomyId, t.commentId] }), index("taxonomy_samples_comment").on(t.commentId)],
);

/** One row per LLM request, for spend tracking, budget caps and reproducibility. */
export const llmCalls = sqliteTable(
  "llm_calls",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id").references(() => projects.id, { onDelete: "cascade" }),
    purpose: text("purpose").notNull(),
    model: text("model").notNull(),
    promptVersion: text("prompt_version"),
    inputTokens: integer("input_tokens").notNull().default(0),
    /** Includes hidden "thinking" tokens, which are billed as output. */
    outputTokens: integer("output_tokens").notNull().default(0),
    costUsd: real("cost_usd").notNull().default(0),
    createdAt: text("created_at").notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`),
  },
  (t) => [index("llm_calls_project").on(t.projectId)],
);

export const jobs = sqliteTable(
  "jobs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id").references(() => projects.id, { onDelete: "cascade" }),
    type: text("type", { enum: ["extract", "filter", "taxonomy", "classify", "cluster", "generate", "demo"] }).notNull(),
    status: text("status", {
      enum: ["queued", "running", "paused", "failed", "done", "cancelled"],
    })
      .notNull()
      .default("queued"),
    progressCurrent: integer("progress_current").notNull().default(0),
    progressTotal: integer("progress_total").notNull().default(0),
    payload: text("payload", { mode: "json" }).$type<Record<string, unknown>>(),
    checkpoint: text("checkpoint", { mode: "json" }).$type<Record<string, unknown>>(),
    pausedUntil: text("paused_until"), // auto-resume time (e.g. rate-limit reset)
    stopRequested: text("stop_requested", { enum: ["pause", "cancel"] }),
    heartbeatAt: text("heartbeat_at"),
    summary: text("summary", { mode: "json" }).$type<Record<string, unknown>>(),
    error: text("error"),
    createdAt: text("created_at").notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`),
    startedAt: text("started_at"),
    finishedAt: text("finished_at"),
  },
  (t) => [index("jobs_status").on(t.status), index("jobs_project").on(t.projectId)],
);

export const jobLogs = sqliteTable(
  "job_logs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    jobId: integer("job_id").notNull().references(() => jobs.id, { onDelete: "cascade" }),
    level: text("level", { enum: ["info", "warn", "error"] }).notNull(),
    message: text("message").notNull(),
    at: text("at").notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`),
  },
  (t) => [index("job_logs_job").on(t.jobId, t.id)],
);

export const manualLabels = sqliteTable("manual_labels", {
  commentId: integer("comment_id").primaryKey().references(() => comments.id, { onDelete: "cascade" }),
  projectId: integer("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  category: text("category"),
  labeledAt: text("labeled_at"),
});

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value"),
  isSecret: integer("is_secret").notNull().default(0), // secret values are stored encrypted
});

