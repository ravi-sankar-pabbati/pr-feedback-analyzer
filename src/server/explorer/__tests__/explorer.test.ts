import { describe, expect, it } from "vitest";
import { schema } from "../../db";
import { memoryDb } from "../../__tests__/helpers";
import { categoryBreakdown } from "../../metrics/queries";
import {
  correctionStats,
  explorerWhere,
  ftsQuery,
  getCommentDetail,
  githubCommentUrl,
  listComments,
  parseExplorerFilters,
  setManualLabels,
} from "../service";

function seed() {
  const { db } = memoryDb();
  const pid = db.insert(schema.projects).values({ repoUrl: "https://github.com/o/r", owner: "o", name: "r" }).returning().get().id;
  for (const [i, name] of ["Error handling", "Style", "Unclear"].entries()) {
    db.insert(schema.taxonomy).values({ projectId: pid, name, isLocked: 1, isSystem: name === "Unclear" ? 1 : 0, position: i }).run();
  }
  for (const n of [1, 2]) {
    db.insert(schema.prs).values({ id: 100 + n, projectId: pid, number: n, title: `PR ${n}`, author: "alice", authorType: "User", state: "merged", createdAt: `2026-01-0${n}T00:00:00Z` }).run();
  }
  let gid = 1;
  const add = (
    prNumber: number,
    author: string,
    body: string,
    a: { category: string; severity?: "low" | "medium" | "high"; confidence?: number; bot?: boolean } | null,
    extra: Partial<typeof schema.comments.$inferInsert> = {},
  ) => {
    const c = db
      .insert(schema.comments)
      .values({ githubId: gid++, projectId: pid, prId: 100 + prNumber, type: "review_comment", author, authorType: a?.bot ? "Bot" : "User", body, createdAt: `2026-01-0${prNumber}T0${gid}:00:00Z`, path: "src/a/x.ts", ...extra })
      .returning()
      .get();
    if (a) {
      db.insert(schema.commentAnalysis)
        .values({ commentId: c.id, projectId: pid, isSubstantive: 1, isAiGenerated: a.bot ? 1 : 0, category: a.category, severity: a.severity ?? "medium", confidence: a.confidence ?? 0.9, summary: "sum", model: "m", promptVersion: "classify@v2" })
        .run();
    }
    return c;
  };
  const c1 = add(1, "carol", "Please handle the null pointer exception here", { category: "Error handling", severity: "high", confidence: 0.95 });
  const c2 = add(1, "review-bot[bot]", "Variable naming is inconsistent", { category: "Style", severity: "low", confidence: 0.6, bot: true });
  const c3 = add(2, "dave", "Not sure what this does", { category: "Unclear", severity: "low", confidence: 0.3 }, { path: "docs/a.md" });
  const c4 = add(2, "carol", "Totally unrelated: 100% coverage!", { category: "Style", severity: "medium", confidence: 0.8 });
  // noise: must never be listed
  const n = add(1, "erin", "lgtm", null);
  db.insert(schema.commentAnalysis).values({ commentId: n.id, projectId: pid, isSubstantive: 0, noiseRule: "ack" }).run();
  const f = (query = "") => parseExplorerFilters(pid, new URLSearchParams(query));
  return { db, pid, f, c1, c2, c3, c4 };
}

describe("ftsQuery", () => {
  it("quotes words and prefix-matches so user input can't break FTS syntax", () => {
    expect(ftsQuery("null pointer")).toBe('"null"* "pointer"*');
    expect(ftsQuery('foo AND "bar" OR (baz)')).toBe('"foo"* "AND"* "bar"* "OR"* "baz"*');
    expect(ftsQuery("***")).toBeNull();
    expect(ftsQuery("")).toBeNull();
  });
});

describe("listComments", () => {
  it("lists kept comments only, with the effective category and a GitHub link", () => {
    const { db, f } = seed();
    const r = listComments(db, f());
    expect(r.total).toBe(4);
    expect(r.rows.map((x) => x.snippet)).not.toContain("lgtm");
    expect(r.rows[0]).toMatchObject({ prNumber: 2, corrected: false });
  });

  it("searches the body with FTS (prefix, multi-word, punctuation-safe)", () => {
    const { db, f } = seed();
    expect(listComments(db, f("q=pointer")).rows.map((r) => r.snippet)).toEqual(["Please handle the null pointer exception here"]);
    expect(listComments(db, f("q=null%20point")).total).toBe(1); // prefix match
    expect(listComments(db, f("q=100%25")).total).toBe(1); // "%" is just punctuation
    expect(listComments(db, f('q=%22%20OR%20*')).total).toBe(0); // junk matches nothing, doesn't throw
    expect(listComments(db, f("q=nonexistentword")).total).toBe(0);
  });

  it("keeps the search index in sync when a comment body is edited or deleted", () => {
    const { db, f, c1 } = seed();
    db.update(schema.comments).set({ body: "Rewritten about caching" }).where(sqlId(c1.id)).run();
    expect(listComments(db, f("q=pointer")).total).toBe(0);
    expect(listComments(db, f("q=caching")).total).toBe(1);
    db.delete(schema.comments).where(sqlId(c1.id)).run();
    expect(listComments(db, f("q=caching")).total).toBe(0);
  });

  it("filters by author type, severity, confidence range, unclear-only, path prefix and category", () => {
    const { db, f } = seed();
    expect(listComments(db, f("authorType=bot")).rows.map((r) => r.author)).toEqual(["review-bot[bot]"]);
    expect(listComments(db, f("authorType=human")).total).toBe(3);
    expect(listComments(db, f("severity=high")).total).toBe(1);
    expect(listComments(db, f("minConfidence=0.7&maxConfidence=0.9")).total).toBe(1);
    expect(listComments(db, f("unclearOnly=true")).rows.map((r) => r.category)).toEqual(["Unclear"]);
    expect(listComments(db, f("path=docs/")).total).toBe(1);
    expect(listComments(db, f("category=Style")).total).toBe(2);
    expect(listComments(db, f("author=carol")).total).toBe(2);
  });

  it("combines filters with AND", () => {
    const { db, f } = seed();
    expect(listComments(db, f("category=Style&authorType=human")).total).toBe(1);
    expect(listComments(db, f("q=naming&authorType=human")).total).toBe(0);
  });

  it("sorts (NULLs last) and paginates stably", () => {
    const { db, f } = seed();
    const asc = listComments(db, f(), { sort: "confidence", dir: "asc" }).rows.map((r) => r.confidence);
    expect(asc).toEqual([0.3, 0.6, 0.8, 0.95]);
    const p1 = listComments(db, f(), { sort: "category", pageSize: 3, page: 1 });
    const p2 = listComments(db, f(), { sort: "category", pageSize: 3, page: 2 });
    expect(p1.rows).toHaveLength(3);
    expect(p2.rows).toHaveLength(1);
    expect(new Set([...p1.rows, ...p2.rows].map((r) => r.id)).size).toBe(4);
  });

  it("builds the GitHub link for each comment type when none is stored", () => {
    const base = "https://github.com/o/r";
    expect(githubCommentUrl(base, 7, { type: "review_comment", githubId: 5, htmlUrl: null })).toBe(`${base}/pull/7#discussion_r5`);
    expect(githubCommentUrl(base + "/", 7, { type: "issue", githubId: 5, htmlUrl: null })).toBe(`${base}/pull/7#issuecomment-5`);
    expect(githubCommentUrl(base, 7, { type: "review", githubId: 5, htmlUrl: null })).toBe(`${base}/pull/7#pullrequestreview-5`);
    expect(githubCommentUrl(base, 7, { type: "issue", githubId: 5, htmlUrl: "https://x/y" })).toBe("https://x/y");
  });

  it("explorerWhere is a valid fragment with no filters beyond the project", () => {
    const { f } = seed();
    expect(explorerWhere(f())).toBeTruthy();
  });
});

describe("manual corrections", () => {
  it("override the model label in the list, the filters and the dashboard counts", () => {
    const { db, pid, f, c1, c4 } = seed();
    const counts = () => Object.fromEntries(categoryBreakdown(db, f()).rows.map((c) => [c.category, c.total]));
    expect(counts()).toMatchObject({ "Error handling": 1, Style: 2, Unclear: 1 });

    expect(setManualLabels(db, pid, [c1.id, c4.id], "Unclear")).toBe(2);
    expect(counts()).toMatchObject({ Style: 1, Unclear: 3 });
    expect(counts()["Error handling"] ?? 0).toBe(0);

    const row = listComments(db, f("correctedOnly=true")).rows;
    expect(row.map((r) => r.id).sort()).toEqual([c1.id, c4.id].sort());
    expect(row.every((r) => r.corrected && r.category === "Unclear")).toBe(true);
    expect(row.find((r) => r.id === c1.id)?.modelCategory).toBe("Error handling");
    expect(listComments(db, f("category=Unclear")).total).toBe(3);
    expect(listComments(db, f("category=Error%20handling")).total).toBe(0);
  });

  it("can be cleared again, and clearing a comment that has no correction is a no-op", () => {
    const { db, pid, f, c1, c2 } = seed();
    setManualLabels(db, pid, [c1.id], "Style");
    expect(setManualLabels(db, pid, [c1.id], null)).toBe(1);
    expect(setManualLabels(db, pid, [c2.id], null)).toBe(0);
    expect(listComments(db, f("correctedOnly=true")).total).toBe(0);
    expect(getCommentDetail(db, pid, c1.id).category).toBe("Error handling");
  });

  it("re-correcting replaces the earlier correction (one per comment) and matches names case-insensitively", () => {
    const { db, pid, c1 } = seed();
    setManualLabels(db, pid, [c1.id], "Style");
    setManualLabels(db, pid, [c1.id], "error HANDLING");
    expect(db.select().from(schema.manualLabels).all()).toHaveLength(1);
    expect(getCommentDetail(db, pid, c1.id).category).toBe("Error handling");
  });

  it("rejects categories outside the taxonomy, and ignores comments from other projects", () => {
    const { db, pid, c1 } = seed();
    expect(() => setManualLabels(db, pid, [c1.id], "Made up")).toThrow(/taxonomy/);
    const other = db.insert(schema.projects).values({ repoUrl: "https://github.com/x/y" }).returning().get().id;
    expect(setManualLabels(db, other, [c1.id], "Unclear")).toBe(0);
    expect(db.select().from(schema.manualLabels).all()).toHaveLength(0);
  });

  it("counts corrections and how many disagreed with the model, for the validation view", () => {
    const { db, pid, c1, c2, c3 } = seed();
    setManualLabels(db, pid, [c1.id], "Error handling"); // confirms the model
    setManualLabels(db, pid, [c2.id], "Error handling"); // model said Style
    setManualLabels(db, pid, [c3.id], "Style"); // model said Unclear
    expect(correctionStats(db, pid)).toEqual({ corrected: 3, changedFromModel: 2, agreed: 1 });
  });
});

describe("getCommentDetail", () => {
  it("returns the full comment, model reasoning, and the review thread around it", () => {
    const { db, pid, c1 } = seed();
    const reply = db
      .insert(schema.comments)
      .values({ githubId: 900, projectId: pid, prId: 101, type: "review_comment", author: "alice", authorType: "User", body: "Fixed <!-- hidden --> thanks", createdAt: "2026-01-05T00:00:00Z", inReplyToId: c1.githubId, path: "src/a/x.ts" })
      .returning()
      .get();
    const d = getCommentDetail(db, pid, c1.id);
    expect(d).toMatchObject({ summary: "sum", model: "m", promptVersion: "classify@v2", prNumber: 1, severity: "high" });
    expect(d.parent).toBeNull();
    expect(d.thread.map((t) => t.id)).toEqual([reply.id]);

    const dr = getCommentDetail(db, pid, reply.id);
    expect(dr.parent?.id).toBe(c1.id);
    expect(dr.body).not.toContain("hidden"); // bot/HTML markup is stripped
    expect(dr.body).toContain("thanks");
    expect(dr.thread.map((t) => t.id)).toEqual([c1.id]);
  });

  it("404s for a comment in another project", () => {
    const { db, c1 } = seed();
    const other = db.insert(schema.projects).values({ repoUrl: "https://github.com/x/y" }).returning().get().id;
    expect(() => getCommentDetail(db, other, c1.id)).toThrow(/doesn't exist/);
  });
});

import { eq } from "drizzle-orm";
function sqlId(id: number) {
  return eq(schema.comments.id, id);
}

describe("taxonomy edits keep hand corrections pointing at a real category", () => {
  it("follows a rename, a merge, and moves to Unclear on delete", async () => {
    const { updateCategory, mergeCategories, deleteCategory } = await import("../../taxonomy/service");
    const { db, pid, c1, c2, c3 } = seed();
    const id = (name: string) => db.select().from(schema.taxonomy).all().find((t) => t.name === name)!.id;
    const label = (cid: number) => getCommentDetail(db, pid, cid).category;
    setManualLabels(db, pid, [c1.id], "Error handling");
    setManualLabels(db, pid, [c2.id], "Style");
    db.update(schema.taxonomy).set({ isLocked: 0 }).run();

    updateCategory(db, pid, id("Error handling"), { name: "Robustness" });
    expect(label(c1.id)).toBe("Robustness");

    db.insert(schema.taxonomy).values({ projectId: pid, name: "Naming", position: 9 }).run();
    mergeCategories(db, pid, id("Style"), id("Naming"));
    expect(label(c2.id)).toBe("Naming");

    setManualLabels(db, pid, [c3.id], "Robustness");
    deleteCategory(db, pid, id("Robustness"));
    expect(label(c1.id)).toBe("Unclear");
    expect(label(c3.id)).toBe("Unclear");
  });
});
