import { z } from "zod";
import { redactForLlm } from "../llm/redact";

/** Bump when the naming prompt or output schema changes. */
export const CLUSTER_PROMPT_VERSION = "cluster-name@v1";

export interface ClusterNameInput {
  /** Position in the batch; the model echoes it back. */
  index: number;
  category: string;
  size: number;
  prCount: number;
  /** A handful of one-line summaries from the group, the most typical first. */
  samples: string[];
}

const SYSTEM = [
  "You name recurring code review feedback patterns for an engineering team.",
  "Each group below is a set of review comments that an embedding model judged similar and that all belong to one feedback category.",
  "Name the specific mistake or concern the comments have in common, so a developer can recognise it and avoid it.",
].join(" ");

export function buildNamePrompt(groups: ClusterNameInput[]): { system: string; prompt: string } {
  const body = groups
    .map((g) =>
      [
        `[group ${g.index}] category: ${g.category}; ${g.size} comments across ${g.prCount} pull requests`,
        ...g.samples.map((s) => `- ${redactForLlm(s)}`),
      ].join("\n"),
    )
    .join("\n\n");
  const prompt = [
    "For each group return:",
    "- index: exactly as given",
    "- title: at most 10 words, naming the specific recurring mistake (for example \"Async calls without error handling\"), not the category",
    "- description: one or two sentences saying what reviewers keep pointing out and what to do instead",
    "If the comments in a group are not actually about one thing, name the most common thing and say so in the description.",
    "",
    `Return one result for each of the ${groups.length} groups.`,
    "",
    body,
  ].join("\n");
  return { system: SYSTEM, prompt };
}

export const nameSchema = z.object({
  clusters: z.array(z.object({ index: z.number().int(), title: z.string().min(2).max(160), description: z.string().max(600) })),
});
export type NameResult = z.infer<typeof nameSchema>["clusters"][number];
