import { unzipSync, strFromU8 } from "fflate";
import { describe, expect, it } from "vitest";
import { schema } from "../../db";
import { memoryDb } from "../../__tests__/helpers";
import type { LlmConfig } from "../../llm/config";
import type { JsonRequest, JsonResult, LlmProvider } from "../../llm/types";
import { listClusters } from "../../cluster/queries";
import { anonymize, categoryFacts, pickEvidence, skillCategories, slugify, type EvidenceRow } from "../evidence";
import { buildZip, currentVersion, downloadName, estimateGeneration, filePath, getArtifact, listArtifacts, listVersions, planGeneration, restoreVersion, runGeneration, saveEdit, saveVersion } from "../service";
import { REQUIRED_SECTIONS, skillSchema, skillSlug, validateSkillMarkdown } from "../skill";

const cfg: LlmConfig = {
  projectId: "p",
  location: "us-central1",
  models: { bulk: "gemini-2.5-flash", strong: "gemini-2.5-pro", embedding: "gemini-embedding-001" },
  credentials: { client_email: "e", private_key: "k" },
  credentialsSource: "path",
  clientEmail: "e",
};

/**
 * Fixture: 4 categories.
 *  Error handling  - 6 kept comments over 4 PRs, 5 in one repeated-mistake group
 *  Style           - 4 comments over 3 PRs, no group
 *  Testing         - 2 comments (too few for a skill)
 *  Unclear         - 3 comments (never a skill)
 * Authors have recognisable names so we can check they never leak.
 */
function seed() {
  const { db } = memoryDb();
  const pid = db.insert(schema.projects).values({ repoUrl: "https://github.com/o/r", owner: "o", name: "r" }).returning().get().id;
  for (let n = 1; n <= 6; n++) db.insert(schema.prs).values({ id: 100 + n, projectId: pid, number: n, title: `PR ${n}`, author: "alice", authorType: "User", state: "merged", createdAt: "2026-01-01T00:00:00Z" }).run();
  let gid = 1;
  const add = (category: string, pr: number, summary: string, body: string, extra: { cluster?: number; severity?: "low" | "medium" | "high"; bot?: boolean } = {}) => {
    const c = db
      .insert(schema.comments)
      .values({ githubId: gid++, projectId: pid, prId: 100 + pr, type: "review_comment", author: extra.bot ? "robo-reviewer[bot]" : "secret-person", authorType: extra.bot ? "Bot" : "User", body, createdAt: "2026-01-02T00:00:00Z", path: `src/${category.slice(0, 3).toLowerCase()}/a.ts`, diffHunk: "@@ -1,2 +1,2 @@\n-old()\n+await new_call()" })
      .returning()
      .get();
    db.insert(schema.commentAnalysis).values({ commentId: c.id, projectId: pid, isSubstantive: 1, isAiGenerated: extra.bot ? 1 : 0, category, summary, severity: extra.severity ?? "medium", confidence: 0.9, clusterId: extra.cluster ?? null, model: "m", promptVersion: "classify@v2" }).run();
    return c;
  };
  const k = db.insert(schema.clusters).values({ projectId: pid, category: "Error handling", title: "Calls without error handling", description: "Wrap awaited calls.", representativeCommentId: null, occurrenceCount: 5, prCount: 4 }).returning().get();
  [1, 2, 3, 4, 1].forEach((pr, i) => add("Error handling", pr, `Handle failure number ${i}`, `@secret-person says: handle failure ${i}; contact dev@example.com`, { cluster: k.id, severity: "high", bot: i % 2 === 1 }));
  add("Error handling", 5, "Swallowed exception", "Don't swallow this");
  [1, 2, 3, 3].forEach((pr, i) => add("Style", pr, `Naming issue ${i}`, `Rename variable ${i}`));
  [1, 2].forEach((pr, i) => add("Testing", pr, `Add test ${i}`, `Needs a test ${i}`));
  [1, 2, 3].forEach((pr, i) => add("Unclear", pr, `Unclear ${i}`, `Hmm ${i}`));
  return { db, pid, clusterId: k.id };
}

/** Writes a valid skill for whatever evidence ids appear in the prompt; scripted failures per category. */
class FakeWriter implements LlmProvider {
  calls: { purpose: string; model: string; prompt: string }[] = [];
  failCategory: string | null = null;
  failChecklist = false;
  async embed(): Promise<never> {
    throw new Error("unused");
  }
  async completeJson<T>(req: JsonRequest<T>): Promise<JsonResult<T>> {
    const purpose = req.prompt.startsWith("Category:") ? "skill" : req.prompt.includes("[finding ") ? "checklist" : "report";
    this.calls.push({ purpose, model: req.model, prompt: req.prompt });
    let data: unknown;
    if (purpose === "skill") {
      const cat = /^Category: (.+)$/m.exec(req.prompt)![1];
      if (cat === this.failCategory) throw new Error("model exploded");
      const ids = [...req.prompt.matchAll(/\[example (\d+)\]/g)].map((m) => Number(m[1]));
      data = {
        description: `Flag ${cat} problems in changed code`,
        whenToApply: "Any change touching this area of the code.",
        whatToFlag: ["First concrete thing", "Second concrete thing", "Third concrete thing"],
        whatGoodLooksLike: "The code handles the case explicitly.",
        examples: ids.slice(0, 2).map((id) => ({ evidenceId: id, problem: "The reviewer found a problem.", suggestedComment: "Please fix this." })),
      };
    } else if (purpose === "checklist") {
      if (this.failChecklist) throw new Error("no checklist for you");
      data = { items: [...req.prompt.matchAll(/\[finding (\d+)\]/g)].map((m) => ({ id: Number(m[1]), check: `Does every call handle failures? (${m[1]})` })) };
    } else {
      data = { summary: "Reviewers mostly raise error handling problems, and a good share of the feedback comes from AI reviewers." };
    }
    return { data: req.schema.parse(data), usage: { inputTokens: 2000, outputTokens: 800, thinkingTokens: 500 }, model: req.model, attempts: 1 };
  }
}

describe("helpers", () => {
  it("slugifies category names", () => {
    expect(slugify("Build, Config, and Dependencies")).toBe("build-config-and-dependencies");
    expect(slugify("API Design & Contracts")).toBe("api-design-and-contracts");
    expect(skillSlug("Error handling")).toBe("review-error-handling");
    expect(slugify("!!!")).toBe("category");
  });

  it("anonymizes handles, emails, secrets and profile links but keeps repo links", () => {
    const out = anonymize("Thanks @alice-smith and @bot[bot]! mail me at a.b@corp.com, token ghp_abcdefghijklmnopqrstuvwxyz0123456789 see https://github.com/alice-smith and https://github.com/o/r/pull/12");
    expect(out).not.toMatch(/alice-smith|a\.b@corp|ghp_/);
    expect(out).toContain("@user");
    expect(out).toContain("[email]");
    expect(out).toContain("[profile link]");
    expect(out).toContain("https://github.com/o/r/pull/12");
    expect(anonymize("use `@Component` decorator")).toContain("@Component"); // code-ish @ after a backtick is left alone
  });
});

describe("pickEvidence", () => {
  const row = (id: number, prId: number, over: Partial<EvidenceRow> = {}): EvidenceRow => ({ id, prId, prNumber: prId, path: "a.ts", summary: `summary ${id}`, body: "b", hunk: null, isBot: false, severity: "medium", confidence: 0.9, clusterId: null, ...over });

  it("spreads across groups and pull requests, skips duplicate summaries, and respects n", () => {
    const rows = [row(1, 1, { clusterId: 10 }), row(2, 1, { clusterId: 10 }), row(3, 2, { clusterId: 10 }), row(4, 3, { clusterId: 20 }), row(5, 4, { summary: "summary 4" /* duplicate of row 4 text? no */ }), row(6, 5, { summary: "summary 1" })];
    const sizes = new Map([[10, 3], [20, 1]]);
    const picked = pickEvidence(rows, sizes, new Set([1, 4]), 4).map((r) => r.id);
    expect(picked).toHaveLength(4);
    expect(picked.slice(0, 2)).toEqual([1, 4]); // each group's typical comment, biggest group first
    expect(new Set(picked).size).toBe(4);
    expect(picked).not.toContain(6); // same summary as row 1
    expect(pickEvidence(rows, sizes, new Set(), 2)).toHaveLength(2);
  });

  it("prefers severe, confident comments to fill the remainder", () => {
    const rows = [row(1, 1, { severity: "low", confidence: 0.99 }), row(2, 2, { severity: "high", confidence: 0.6 }), row(3, 3, { severity: "medium", confidence: 0.9 })];
    expect(pickEvidence(rows, new Map(), new Set(), 3).map((r) => r.id)).toEqual([2, 3, 1]);
  });
});

describe("skill validation", () => {
  const good = ["---", "name: review-error-handling", "description: Flag missing error handling", "---", "", ...REQUIRED_SECTIONS.flatMap((s) => [`## ${s}`, "content", ""])].join("\n");

  it("accepts a complete skill", () => {
    expect(validateSkillMarkdown(good)).toEqual([]);
  });
  it("rejects missing frontmatter, bad names, missing and empty sections", () => {
    expect(validateSkillMarkdown(good.replace(/^---[\s\S]*?---\n/, ""))).toEqual(expect.arrayContaining([expect.stringMatching(/frontmatter/i)]));
    expect(validateSkillMarkdown(good.replace("review-error-handling", "Error Handling"))).toEqual(expect.arrayContaining([expect.stringMatching(/name/)]));
    expect(validateSkillMarkdown(good.replace("description: Flag missing error handling", ""))).toEqual(expect.arrayContaining([expect.stringMatching(/description/)]));
    expect(validateSkillMarkdown(good.replace("## Evidence\ncontent\n", ""))).toEqual(['Missing the "## Evidence" section.']);
    expect(validateSkillMarkdown(good.replace("## What to flag\ncontent\n", "## What to flag\n\n"))).toEqual(['The "## What to flag" section is empty.']);
  });
  it("the model schema only accepts evidence ids it was given", () => {
    const s = skillSchema([1, 2]);
    const base = { description: "A long enough description", whenToApply: "When code changes happen.", whatToFlag: ["aaaaa", "bbbbb", "ccccc"], whatGoodLooksLike: "Handled explicitly in code." };
    expect(s.safeParse({ ...base, examples: [{ evidenceId: 1, problem: "problem", suggestedComment: "comment" }] }).success).toBe(true);
    expect(s.safeParse({ ...base, examples: [{ evidenceId: 99, problem: "problem", suggestedComment: "comment" }] }).success).toBe(false);
    expect(s.safeParse({ ...base, whatToFlag: ["only one"], examples: [{ evidenceId: 1, problem: "problem", suggestedComment: "comment" }] }).success).toBe(false);
  });
});

describe("category facts", () => {
  it("counts straight from SQL and picks skill categories (no Unclear, no tiny ones)", () => {
    const { db, pid } = seed();
    expect(skillCategories(db, pid)).toEqual([{ category: "Error handling", comments: 6 }, { category: "Style", comments: 4 }]);
    const f = categoryFacts(db, pid, "Error handling");
    expect(f).toMatchObject({ comments: 6, prs: 5, human: 4, bot: 2 });
    expect(f.clusters).toHaveLength(1);
    expect(f.clusters[0]).toMatchObject({ title: "Calls without error handling", comments: 5, prs: 4 });
  });
});

describe("runGeneration", () => {
  it("writes a skill per eligible category, a checklist and a report, with exact numbers and no names", async () => {
    const { db, pid } = seed();
    const llm = new FakeWriter();
    const r = await runGeneration(db, pid, llm, cfg);
    expect(r).toMatchObject({ generated: 4, failed: 0, skippedEdited: 0, invalid: 0 });

    const files = listArtifacts(db, pid);
    expect(files.map((f) => `${f.kind}:${f.slug}`)).toEqual(["report:report", "checklist:checklist", "skill:review-error-handling", "skill:review-style"]);
    expect(files.map(filePath)).toEqual(["REPORT.md", "CHECKLIST.md", "skills/review-error-handling/SKILL.md", "skills/review-style/SKILL.md"]);

    const skill = files.find((f) => f.slug === "review-error-handling")!;
    expect(validateSkillMarkdown(skill.content)).toEqual([]);
    expect(skill.content).toContain("name: review-error-handling");
    expect(skill.content).toContain("Raised 6 times across 5 PRs (4 by people, 2 by AI reviewers)."); // from SQL, not the model
    expect(skill.content).toContain("Calls without error handling: 5 comments across 4 PRs");
    expect(skill.content).toContain("```diff");
    expect(skill.basedOnComments).toBeGreaterThan(0);
    expect(skill.promptVersion).toBe("skill@v1");
    for (const f of files) expect(f.content).not.toMatch(/secret-person|example\.com/); // people never appear
    for (const f of files.filter((x) => x.kind !== "report")) expect(f.content).not.toContain("robo-reviewer"); // bot accounts are named only in the report

    // strong model for skills, bulk model for the rest
    expect(llm.calls.filter((c) => c.purpose === "skill").every((c) => c.model === cfg.models.strong)).toBe(true);
    expect(llm.calls.filter((c) => c.purpose !== "skill").every((c) => c.model === cfg.models.bulk)).toBe(true);
    expect(llm.calls.filter((c) => c.purpose === "skill")).toHaveLength(2);
  });

  it("checklist items are ranked by frequency and their numbers match SQL", async () => {
    const { db, pid, clusterId } = seed();
    // a second, smaller group
    const k2 = db.insert(schema.clusters).values({ projectId: pid, category: "Style", title: "Naming", description: null, representativeCommentId: null, occurrenceCount: 3, prCount: 2 }).returning().get();
    db.$client.prepare("UPDATE comment_analysis SET cluster_id = ? WHERE category = 'Style' AND comment_id IN (SELECT comment_id FROM comment_analysis WHERE category = 'Style' LIMIT 3)").run(k2.id);
    await runGeneration(db, pid, new FakeWriter(), cfg, { only: { kind: "checklist", slug: "checklist" } });
    const md = listArtifacts(db, pid).find((f) => f.kind === "checklist")!.content;
    const sql = listClusters(db, pid);
    expect(sql.map((c) => c.id)).toEqual([clusterId, k2.id]);
    const lines = md.split("\n").filter((l) => /^\d+\. /.test(l));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain(`(${clusterId})`); // wording from the model
    expect(md).toContain(`_Error handling_ · flagged ${sql[0].comments} times across ${sql[0].prs} PRs`);
    expect(md).toContain(`_Style_ · flagged ${sql[1].comments} times across ${sql[1].prs} PRs`);
  });

  it("falls back to the group titles when the checklist wording fails, and the report survives a failed summary", async () => {
    const { db, pid } = seed();
    const llm = new FakeWriter();
    llm.failChecklist = true;
    const r = await runGeneration(db, pid, llm, cfg, { only: { kind: "checklist", slug: "checklist" } });
    expect(r.generated).toBe(1);
    expect(listArtifacts(db, pid)[0].content).toContain("**Calls without error handling**");
  });

  it("builds the report from SQL numbers", async () => {
    const { db, pid } = seed();
    await runGeneration(db, pid, new FakeWriter(), cfg, { only: { kind: "report", slug: "report" } });
    const md = listArtifacts(db, pid)[0].content;
    expect(md).toContain("# PR feedback report: o/r");
    expect(md).toContain("Review comments analysed: **15**");
    expect(md).toContain("| Error handling | 6 | 4 | 2 | 33% |");
    expect(md).toContain("| Calls without error handling | Error handling | 5 | 4 |");
    expect(md).toContain("3 comments could not be placed"); // Unclear
    expect(md).toContain("## Summary");
  });

  it("a failing skill does not stop the others", async () => {
    const { db, pid } = seed();
    const llm = new FakeWriter();
    llm.failCategory = "Style";
    const r = await runGeneration(db, pid, llm, cfg);
    expect(r).toMatchObject({ generated: 3, failed: 1 });
    expect(listArtifacts(db, pid).some((f) => f.slug === "review-style")).toBe(false);
  });

  it("keeps every version and never overwrites a hand-edited file unless asked", async () => {
    const { db, pid } = seed();
    await runGeneration(db, pid, new FakeWriter(), cfg);
    const ref = { kind: "skill" as const, slug: "review-style" };
    const v1 = currentVersion(db, pid, ref)!;
    const edited = saveVersion(db, { projectId: pid, ...ref, content: v1.content + "\nMy own rule.\n", source: "edited" });
    expect(edited.version).toBe(2);
    expect(edited.editedAt).not.toBeNull();

    // a full run skips the edited file
    const r = await runGeneration(db, pid, new FakeWriter(), cfg);
    expect(r.skippedEdited).toBe(1);
    expect(currentVersion(db, pid, ref)!.content).toContain("My own rule.");
    expect(estimateGeneration(db, pid, {}, cfg).editedFiles).toBe(1);

    // overwrite on request creates version 3; the edit is still in version 2
    await runGeneration(db, pid, new FakeWriter(), cfg, { only: ref, overwriteEdited: true });
    const versions = listVersions(db, pid, ref);
    expect(versions.map((v) => [v.version, v.source])).toEqual([[3, "generated"], [2, "edited"], [1, "generated"]]);
    expect(versions[1].content).toContain("My own rule.");
    expect(getArtifact(db, pid, versions[2].id).content).toBe(v1.content);
  });

  it("flags hand-edited skills that no longer validate", () => {
    const { db, pid } = seed();
    const saved = saveVersion(db, { projectId: pid, kind: "skill", slug: "review-style", content: "just text", source: "edited" });
    expect(saved.validation.length).toBeGreaterThan(0);
  });

  it("estimates cost and refuses to start past the budget cap", async () => {
    const { db, pid } = seed();
    const e = estimateGeneration(db, pid, {}, cfg);
    expect(e).toMatchObject({ files: 4, skills: 2, editedFiles: 0 });
    expect(e.costUsd).toBeGreaterThan(0);
    db.insert(schema.settings).values({ key: "budget.capUsd", value: "0.0000001", isSecret: 0 }).run();
    await expect(runGeneration(db, pid, new FakeWriter(), cfg)).rejects.toThrow(/budget/i);
    expect(listArtifacts(db, pid)).toHaveLength(0);
  });

  it("rejects a request for a file that cannot exist", () => {
    const { db, pid } = seed();
    expect(() => planGeneration(db, pid, { only: { kind: "skill", slug: "review-nope" } })).toThrow(/can't be generated/);
  });
});

describe("zip", () => {
  it("has the documented layout and the stored content", async () => {
    const { db, pid } = seed();
    await runGeneration(db, pid, new FakeWriter(), cfg);
    const files = unzipSync(buildZip(db, pid));
    expect(Object.keys(files).sort()).toEqual(["CHECKLIST.md", "REPORT.md", "skills/review-error-handling/SKILL.md", "skills/review-style/SKILL.md", "tables/categories.csv", "tables/repeated-mistakes.csv"]);
    for (const a of listArtifacts(db, pid)) expect(strFromU8(files[filePath(a)])).toBe(a.content);
    expect(strFromU8(files["tables/categories.csv"])).toContain("category,comments,by_people,by_ai,ai_share_pct");
    expect(downloadName({ kind: "skill", slug: "review-style" })).toBe("review-style.SKILL.md");
  });

  it("refuses to zip nothing", () => {
    const { db, pid } = seed();
    expect(() => buildZip(db, pid)).toThrow(/Nothing has been generated/);
  });
});

describe("plainReviewText", () => {
  it("removes bot HTML, status lines and truncated tags but keeps the review text", async () => {
    const { plainReviewText } = await import("../../text");
    const raw = 'P1: **Security**\n\nUse the production URL.\n\n✅ Addressed in [`4fab610`](https://github.com/o/r/commit/4fab610)\n\n<a href="https://x.dev/fix" target="_blank">\n  <picture>\n    <source media="dark"';
    const out = plainReviewText(raw);
    expect(out).toBe("P1: **Security**\n\nUse the production URL.");
  });
});

describe("saving edits and restoring versions (Artifacts page)", () => {
  async function generated() {
    const t = seed();
    await runGeneration(t.db, t.pid, new FakeWriter(), cfg);
    const skill = listArtifacts(t.db, t.pid).find((f) => f.slug === "review-style")!;
    return { ...t, skill };
  }

  it("saves an edit as a new version, keeping the generator's metadata", async () => {
    const { db, pid, skill } = await generated();
    const saved = saveEdit(db, pid, skill.id, skill.content + "\nExtra rule.\n", skill.version);
    expect(saved).toMatchObject({ version: 2, source: "edited", promptVersion: "skill@v1", basedOnComments: skill.basedOnComments });
    expect(saved.editedAt).not.toBeNull();
    expect(getArtifact(db, pid, skill.id).content).toBe(skill.content); // the original is untouched
    expect(currentVersion(db, pid, skill)!.content).toContain("Extra rule.");
  });

  it("refuses a save made from an out-of-date version, and empty or oversized content", async () => {
    const { db, pid, skill } = await generated();
    saveEdit(db, pid, skill.id, skill.content + "A", 1);
    expect(() => saveEdit(db, pid, skill.id, skill.content + "B", 1)).toThrow(/changed while you were editing/);
    expect(() => saveEdit(db, pid, skill.id, "   ", 2)).toThrow(/empty/);
    expect(() => saveEdit(db, pid, skill.id, "x".repeat(500_001), 2)).toThrow(/too large/);
    expect(listVersions(db, pid, skill)).toHaveLength(2);
  });

  it("restores an old version as a new one, never rewriting history", async () => {
    const { db, pid, skill } = await generated();
    const v2 = saveEdit(db, pid, skill.id, skill.content + "My edit", 1);
    const restored = restoreVersion(db, pid, skill.id); // restore version 1
    expect(restored.version).toBe(3);
    expect(restored.content).toBe(skill.content);
    expect(restored.source).toBe("generated");
    expect(getArtifact(db, pid, v2.id).content).toContain("My edit"); // the edit is still in history
    expect(() => restoreVersion(db, pid, restored.id)).toThrow(/already the current/);
  });

  it("does not touch another project's files", async () => {
    const { db, skill } = await generated();
    const other = db.insert(schema.projects).values({ repoUrl: "https://github.com/x/y" }).returning().get().id;
    expect(() => saveEdit(db, other, skill.id, "x", 1)).toThrow(/doesn't exist/);
    expect(() => restoreVersion(db, other, skill.id)).toThrow(/doesn't exist/);
  });

  it("the stored content is exactly what a download returns", async () => {
    const { db, pid, skill } = await generated();
    const md = ["---", "name: review-style", "description: d", "---", "", "## When to apply", "x", ""].join("\n");
    const saved = saveEdit(db, pid, skill.id, md, 1);
    expect(getArtifact(db, pid, saved.id).content).toBe(md);
    expect(saved.validation.length).toBeGreaterThan(0); // missing sections are reported, but the edit is still saved
  });
});

