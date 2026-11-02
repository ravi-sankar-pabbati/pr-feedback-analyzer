import { z } from "zod";
import type { CategoryFacts, EvidenceItem } from "./evidence";
import { slugify } from "./evidence";

/** Bump when the skill prompt or output schema changes. */
export const SKILL_PROMPT_VERSION = "skill@v1";

export const skillSlug = (category: string) => `review-${slugify(category)}`;

// ------------------------------------------------------------------------------ model output

/** What the model writes. Everything numeric, every quoted comment and every code hunk is added by us from the database. */
export function skillSchema(validEvidenceIds: number[]) {
  const valid = new Set(validEvidenceIds);
  return z.object({
    description: z.string().min(10).max(200).describe("One line, no line breaks: what the reviewer should flag."),
    whenToApply: z.string().min(10).max(500),
    whatToFlag: z.array(z.string().min(5).max(240)).min(3).max(8),
    whatGoodLooksLike: z.string().min(10).max(600),
    examples: z
      .array(
        z.object({
          evidenceId: z.number().int(),
          problem: z.string().min(5).max(300),
          suggestedComment: z.string().min(5).max(300),
        }),
      )
      .min(1)
      .max(5)
      .superRefine((list, ctx) => {
        list.forEach((e, i) => {
          if (!valid.has(e.evidenceId)) ctx.addIssue({ code: "custom", path: [i, "evidenceId"], message: `evidenceId ${e.evidenceId} is not one of the provided examples` });
        });
      }),
  });
}
export type SkillContent = z.infer<ReturnType<typeof skillSchema>>;

const SYSTEM = [
  "You write review skill files: short instructions that an AI code reviewer follows to catch one kind of problem in pull requests.",
  "The files are built from real review comments that this team's reviewers actually left, so they must be specific to those patterns, never generic best-practice advice.",
  "Use only the numbered examples you are given. Do not invent examples, file names, numbers or people.",
].join(" ");

export function buildSkillPrompt(facts: CategoryFacts, evidence: EvidenceItem[]): { system: string; prompt: string } {
  const groups = facts.clusters.slice(0, 6).map((c) => `- ${c.title}${c.description ? `: ${c.description}` : ""} (${c.comments} comments)`);
  const examples = evidence.map((e) =>
    [
      `[example ${e.id}] ${e.path ? `file ${e.path}` : "PR conversation"}`,
      `summary: ${e.summary}`,
      `reviewer comment: ${e.comment}`,
      e.hunk ? `code:\n${e.hunk}` : null,
    ]
      .filter(Boolean)
      .join("\n"),
  );
  const prompt = [
    `Category: ${facts.category}`,
    `Reviewers raised this ${facts.comments} times across ${facts.prs} pull requests.`,
    groups.length ? `Recurring patterns already found in this category:\n${groups.join("\n")}` : "",
    "",
    "Write the skill with these parts:",
    "- description: one line saying what to flag; it becomes the skill's summary",
    "- whenToApply: one to three sentences describing which changes should trigger this skill",
    "- whatToFlag: 3 to 8 bullets, each a concrete thing to look for in a diff that matches the examples (not a platitude)",
    "- whatGoodLooksLike: what a correct change does instead, based on what the reviewers asked for",
    "- examples: pick 2 to 5 of the numbered examples that best show different patterns. For each give its evidenceId (the number), the problem in your own words, and suggestedComment: the comment a reviewer should leave for that kind of problem (one or two sentences, polite, specific, no names)",
    "",
    "Write nothing that the examples do not support. Do not mention the examples' numbers inside the prose.",
    "",
    "Examples:",
    "",
    examples.join("\n\n"),
  ]
    .filter((l) => l !== "")
    .join("\n");
  return { system: SYSTEM, prompt };
}

// ------------------------------------------------------------------------------ rendering

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const quote = (s: string) => s.split("\n").map((l) => `> ${l}`.trimEnd()).join("\n");
const plural = (n: number, word: string) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;

/** Fixed-format SKILL.md. The model fills the prose; evidence, quotes, hunks and every number come from the database. */
export function renderSkill(category: string, facts: CategoryFacts, content: SkillContent, evidence: EvidenceItem[]): string {
  const byId = new Map(evidence.map((e) => [e.id, e]));
  const lines: string[] = ["---", `name: ${skillSlug(category)}`, `description: ${oneLine(content.description)}`, "---", ""];
  lines.push("## When to apply", content.whenToApply.trim(), "");
  lines.push("## What to flag", ...content.whatToFlag.map((b) => `- ${oneLine(b)}`), "");
  lines.push("## What good looks like", content.whatGoodLooksLike.trim(), "");
  lines.push("## Example violations", "");
  content.examples.forEach((ex, i) => {
    const e = byId.get(ex.evidenceId);
    if (!e) return;
    lines.push(`### Example ${i + 1}${e.path ? ` (\`${e.path}\`)` : ""}`);
    if (e.hunk) lines.push("```diff", e.hunk.trimEnd(), "```");
    lines.push("Reviewer comment:", quote(e.comment), "", `**Problem:** ${oneLine(ex.problem)}`, "", `**Suggested comment:** ${oneLine(ex.suggestedComment)}`, "");
  });
  const top = evidence[0];
  lines.push("## Evidence");
  lines.push(
    `Raised ${plural(facts.comments, "time")} across ${plural(facts.prs, "PR")} (${facts.human.toLocaleString("en-US")} by people, ${facts.bot.toLocaleString("en-US")} by AI reviewers).` +
      (top ? ` Example: PR #${top.prNumber}${top.path ? `, ${top.path}` : ""}.` : ""),
  );
  if (facts.clusters.length) {
    lines.push("", "Most repeated patterns:");
    for (const c of facts.clusters.slice(0, 3)) lines.push(`- ${oneLine(c.title)}: ${plural(c.comments, "comment")} across ${plural(c.prs, "PR")}`);
  }
  return lines.join("\n") + "\n";
}

export { REQUIRED_SECTIONS, validateSkillMarkdown } from "./skill-validate";
