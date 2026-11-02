import type { EmbedRequest, EmbedResult, JsonRequest, JsonResult, LlmProvider } from "./types";

/**
 * A deterministic stand-in for Vertex AI, used only by the end-to-end test (`PRFA_FAKE_LLM=1`, see scripts/e2e.ts).
 * It recognises each prompt the app sends and answers with schema-valid output derived from keywords in the comments,
 * so the whole pipeline can run without credentials or network. Never enabled unless the environment variable is set.
 */
export const FAKE_LLM_ENABLED = () => process.env.PRFA_FAKE_LLM === "1";

const THEMES: { match: RegExp; name: string; description: string }[] = [
  { match: /error|exception|catch|null|fail/i, name: "Error handling", description: "Missing or weak handling of failures and bad input." },
  { match: /test|assert|coverage|mock/i, name: "Testing", description: "Missing tests or weak assertions." },
  { match: /rename|naming|readab|clearer|variable name/i, name: "Naming and readability", description: "Unclear names or hard-to-read code." },
];

const commentsIn = (prompt: string): { id: number; text: string }[] =>
  prompt
    .split(/\n(?=\[id=\d+\])/)
    .map((block) => ({ id: Number(/^\[id=(\d+)\]/.exec(block)?.[1]), text: /^comment: ([\s\S]*?)(?:\ncode:|$)/m.exec(block)?.[1] ?? block }))
    .filter((c) => Number.isFinite(c.id));

const themeOf = (text: string) => THEMES.find((t) => t.match.test(text));
const words = (s: string) => s.toLowerCase().match(/[a-z]{3,}/g) ?? [];

function hashWord(w: string): number {
  let h = 2166136261;
  for (let i = 0; i < w.length; i++) h = Math.imul(h ^ w.charCodeAt(i), 16777619);
  return h >>> 0;
}

export class FakeLlmProvider implements LlmProvider {
  async embed(req: EmbedRequest): Promise<EmbedResult> {
    const dims = 64;
    const vectors = req.texts.map((t) => {
      const v = new Array<number>(dims).fill(0);
      for (const w of words(t)) v[hashWord(w) % dims] += 1;
      return v;
    });
    return { vectors, usage: { inputTokens: req.texts.reduce((n, t) => n + Math.ceil(t.length / 4), 0) } };
  }

  async completeJson<T>(req: JsonRequest<T>): Promise<JsonResult<T>> {
    const p = req.prompt;
    let data: unknown;
    if (p.startsWith("Category:")) data = this.skill(p);
    else if (p.includes("[finding ")) data = { items: [...p.matchAll(/\[finding (\d+)\]/g)].map((m) => ({ id: Number(m[1]), check: `Did you check for the recurring problem in finding ${m[1]}?` })) };
    else if (p.includes("[group ")) data = { clusters: [...p.matchAll(/\[group (\d+)\] category: ([^;]+);/g)].map((m) => ({ index: Number(m[1]), title: `Recurring ${m[2].toLowerCase()} problem`, description: "Reviewers keep raising this. Fix it as the examples show." })) };
    else if (p.includes("Categories (use these exact names):")) data = this.classify(p);
    else if (p.includes("Propose 8 to 12 categories") || p.includes("is too broad")) data = this.discover(p);
    else if (p.includes("Write 3 to 5 sentences")) data = { summary: "Reviewers mostly discuss error handling, testing and naming. Most of the feedback comes from AI reviewers, and several mistakes recur across pull requests." };
    else throw new Error(`The fake LLM does not recognise this prompt: ${p.slice(0, 80)}`);
    return { data: req.schema.parse(data), usage: { inputTokens: Math.ceil(p.length / 4), outputTokens: 400, thinkingTokens: 0 }, model: req.model, attempts: 1 };
  }

  private discover(prompt: string) {
    const groups = new Map<string, { description: string; comments: { id: number; confidence: number }[] }>();
    const unclearIds: number[] = [];
    for (const c of commentsIn(prompt)) {
      const t = themeOf(c.text);
      if (!t) {
        unclearIds.push(c.id);
        continue;
      }
      const g = groups.get(t.name) ?? { description: t.description, comments: [] };
      g.comments.push({ id: c.id, confidence: 0.9 });
      groups.set(t.name, g);
    }
    return { categories: [...groups].map(([name, g]) => ({ name, description: g.description, comments: g.comments })), unclearIds };
  }

  private classify(prompt: string) {
    const names = (/Categories \(use these exact names\):\n([\s\S]*?)\n\nFor each comment/.exec(prompt)?.[1] ?? "")
      .split("\n")
      .map((l) => /^- ([^:]+)/.exec(l)?.[1]?.trim())
      .filter((n): n is string => !!n);
    const pick = (text: string) => {
      const t = themeOf(text);
      return (t && names.find((n) => n.toLowerCase() === t.name.toLowerCase())) ?? names.find((n) => n.toLowerCase() === "unclear") ?? names[0];
    };
    return {
      results: commentsIn(prompt).map((c) => ({
        id: c.id,
        category: pick(c.text),
        secondaryCategory: null,
        severity: "medium",
        isActionable: true,
        summary: c.text.replace(/\s+/g, " ").split(" ").slice(0, 14).join(" "),
        confidence: 0.9,
      })),
    };
  }

  private skill(prompt: string) {
    const ids = [...prompt.matchAll(/\[example (\d+)\]/g)].map((m) => Number(m[1]));
    const category = /^Category: (.+)$/m.exec(prompt)?.[1] ?? "this category";
    return {
      description: `Flag ${category.toLowerCase()} problems in changed code`,
      whenToApply: "Any change touching the area these comments were about.",
      whatToFlag: ["The first concrete pattern from the examples", "The second concrete pattern from the examples", "The third concrete pattern from the examples"],
      whatGoodLooksLike: "The code handles the case explicitly, as the reviewers asked.",
      examples: ids.slice(0, 2).map((id) => ({ evidenceId: id, problem: "A reviewer found this problem.", suggestedComment: "Please address this before merging." })),
    };
  }
}
