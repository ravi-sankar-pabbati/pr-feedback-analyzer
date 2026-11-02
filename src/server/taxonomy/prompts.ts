import { z } from "zod";
import { redactForLlm } from "../llm/redact";
import { stripHtmlComments } from "../text";
import type { SampledComment } from "./sampling";

/** Bump the version whenever a prompt changes; it is stored with every call for reproducibility. */
export const PROMPT_VERSIONS = {
  discovery: "taxonomy-discovery@v1",
  split: "taxonomy-split@v1",
} as const;

/** Starting hints from PRD section 8. The model may rename, merge, drop or add to these as the data warrants. */
export const SEED_CATEGORY_HINTS = [
  "Error handling",
  "Testing",
  "Naming and readability",
  "Architecture and design",
  "Performance",
  "Security",
  "Documentation",
  "Style and formatting",
  "Correctness / logic bugs",
  "Config and dependencies",
];

export const UNCLEAR_NAME = "Unclear";

const assignment = z.object({
  id: z.number().int().describe("The id of a sampled comment, exactly as given"),
  confidence: z.number().min(0).max(1).describe("How well the comment fits this category, 0 to 1"),
});

export const categorySetSchema = z.object({
  categories: z
    .array(
      z.object({
        name: z.string().min(2).max(60).describe("Short category name, 1 to 4 words"),
        description: z.string().min(5).max(300).describe("One sentence saying what feedback belongs here"),
        comments: z.array(assignment).describe("Sampled comments that belong to this category"),
      }),
    )
    .min(2)
    .max(20),
  unclearIds: z.array(z.number().int()).describe("Sampled comments that are ambiguous or fit no category"),
});
export type CategorySet = z.infer<typeof categorySetSchema>;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}...` : s);

/** Render one comment for the model: who, where, the text, and the code it was about. Redacted before leaving the machine. */
export function renderComment(c: SampledComment): string {
  const where = c.path ? `inline on ${c.path}${c.line ? `:${c.line}` : ""}` : c.type === "review" ? "review summary" : "PR conversation";
  const lines = [`[id=${c.id}] ${c.isBot ? "AI/bot" : "human"} reviewer, ${where}`];
  if (c.parentBody) lines.push(`replying to: ${redactForLlm(clip(c.parentBody.replace(/\s+/g, " "), 280))}`);
  lines.push(`comment: ${redactForLlm(clip(stripHtmlComments(c.body), 700))}`);
  if (c.diffHunk) {
    const hunk = c.diffHunk.split("\n").slice(-8).join("\n");
    lines.push(`code:\n${redactForLlm(clip(hunk, 500))}`);
  }
  return lines.join("\n");
}

const SYSTEM = [
  "You are an expert software engineer analysing code review feedback from a pull request history.",
  "Your job is to discover a small, stable set of categories that describe WHAT KIND of feedback reviewers give,",
  "so a team can build a review checklist from it. Categories describe the nature of the feedback (for example error handling,",
  "testing, naming, security), not the files or features involved. Be concrete and base every decision on the comments provided.",
].join(" ");

export function buildDiscoveryPrompt(samples: SampledComment[], opts: { useHints: boolean }): { system: string; prompt: string } {
  const hints = opts.useHints
    ? `\nStarting hints (rename, merge, drop or add to these as the data warrants; do not force-fit):\n${SEED_CATEGORY_HINTS.map((h) => `- ${h}`).join("\n")}\n`
    : "";
  const prompt = [
    `Below are ${samples.length} review comments sampled from one repository. Propose 8 to 12 categories of feedback.`,
    "",
    "Rules:",
    "- Categories must be mutually exclusive and together cover most comments. Prefer fewer, clearer categories over many narrow ones.",
    "- Name each category in 1 to 4 words, in Title Case. Do NOT use the name 'Unclear'; that bucket is created for you.",
    "- Assign every comment to at most one category, with a confidence from 0 to 1. Use only the ids shown.",
    "- Use unclearIds sparingly: only for comments that are genuinely ambiguous or are not review feedback. Aim for well under 15% of comments.",
    "- A category needs at least 3 comments; fold smaller groups into a broader category.",
    hints,
    "Comments:",
    "",
    samples.map(renderComment).join("\n\n"),
  ].join("\n");
  return { system: SYSTEM, prompt };
}

export function buildSplitPrompt(category: { name: string; description: string | null }, samples: SampledComment[]): { system: string; prompt: string } {
  const prompt = [
    `The category "${category.name}"${category.description ? ` (${category.description})` : ""} is too broad.`,
    `Split it into 2 to 4 more specific categories using the ${samples.length} comments below.`,
    "",
    "Rules:",
    "- Each new category needs a clear 1 to 4 word Title Case name and a one-sentence description.",
    "- Assign each comment to at most one new category, with a confidence from 0 to 1. Use only the ids shown.",
    "- Put a comment in unclearIds if it does not fit any of the new categories.",
    "- Do not reuse the name 'Unclear'.",
    "",
    "Comments:",
    "",
    samples.map(renderComment).join("\n\n"),
  ].join("\n");
  return { system: SYSTEM, prompt };
}
