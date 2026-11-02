import { z } from "zod";
import { redactForLlm } from "../llm/redact";
import { stripHtmlComments } from "../text";

/** Bump when the prompt or output schema changes; stored with every label so old labels can be identified and refreshed. */
export const CLASSIFY_PROMPT_VERSION = "classify@v2";

/** Below this confidence a label is not trusted: the comment is filed under Unclear and the guess kept as the secondary category. */
export const LOW_CONFIDENCE = 0.5;

export const UNCLEAR = "Unclear";

export interface ClassifyCategory {
  name: string;
  description: string | null;
}

export interface ClassifyInput {
  id: number;
  prTitle: string | null;
  prNumber: number;
  author: string | null;
  isBot: boolean;
  type: "issue" | "review_comment" | "review";
  path: string | null;
  line: number | null;
  body: string;
  diffHunk: string | null;
  parentBody: string | null;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}...` : s);

/** One comment as the model sees it, with its context. Secrets and bot boilerplate are removed first. */
export function renderForClassification(c: ClassifyInput): string {
  const where = c.path ? `inline on ${c.path}${c.line ? `:${c.line}` : ""}` : c.type === "review" ? "review summary" : "PR conversation";
  const lines = [`[id=${c.id}] ${c.isBot ? "AI/bot" : "human"} reviewer, ${where}`];
  if (c.prTitle) lines.push(`PR title: ${redactForLlm(clip(c.prTitle, 160))}`);
  if (c.parentBody) lines.push(`replying to: ${redactForLlm(clip(stripHtmlComments(c.parentBody).replace(/\s+/g, " "), 280))}`);
  lines.push(`comment: ${redactForLlm(clip(stripHtmlComments(c.body), 900))}`);
  if (c.diffHunk) lines.push(`code:\n${redactForLlm(clip(c.diffHunk.split("\n").slice(-8).join("\n"), 500))}`);
  return lines.join("\n");
}

const SYSTEM = [
  "You classify code review comments from a pull request history into a fixed taxonomy, so a team can see what kinds of feedback recur.",
  "Judge the nature of the feedback (what the reviewer is asking to change or pointing out), not the file or feature it concerns.",
  "Use the code and the comment it replies to as context. Be consistent: similar comments must get the same category.",
].join(" ");

export function buildClassifyPrompt(categories: ClassifyCategory[], comments: ClassifyInput[]): { system: string; prompt: string } {
  const list = categories.map((c) => `- ${c.name}${c.description ? `: ${c.description}` : ""}`).join("\n");
  const prompt = [
    "Categories (use these exact names):",
    list,
    "",
    "For each comment return:",
    "- id: exactly as given",
    "- category: the single best-fitting category",
    "- secondaryCategory: a second category only if the comment clearly spans two; otherwise null",
    "- severity: low (nit, style, question), medium (should be fixed), high (bug, security, data loss, or blocks merging)",
    "- isActionable: true if it asks for, or clearly implies, a concrete change",
    "- summary: at most 20 words, a neutral restatement of the issue; no names",
    "- confidence: your honest certainty that the category is right, from 0 to 1. Be calibrated, not optimistic:",
    "    0.9-1.0 only when exactly one category clearly fits and no other is a reasonable alternative;",
    "    0.6-0.8 when it is the best fit but another category is a reasonable alternative (then set secondaryCategory too);",
    "    below 0.5 when you are guessing or lack the context to tell. Most comments should NOT get 1.0.",
    `    If the context is insufficient to tell, choose ${UNCLEAR}.`,
    "",
    `Return one result for each of the ${comments.length} comments below.`,
    "",
    "Comments:",
    "",
    comments.map(renderForClassification).join("\n\n"),
  ].join("\n");
  return { system: SYSTEM, prompt };
}

/** Output schema for one batch. Category fields are enums of the locked names, so the model can't invent categories. */
export function classifySchema(names: string[]) {
  const category = z.enum(names as [string, ...string[]]);
  const result = z.object({
    id: z.number().int(),
    category,
    secondaryCategory: category.nullable(),
    severity: z.enum(["low", "medium", "high"]),
    isActionable: z.boolean(),
    summary: z.string().max(240),
    confidence: z.number().min(0).max(1),
  });
  return z.object({ results: z.array(result) });
}
export type ClassifyResult = z.infer<ReturnType<typeof classifySchema>>["results"][number];
