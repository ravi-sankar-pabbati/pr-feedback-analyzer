import { normalizeLogin } from "./bots";

export type CommentKind = "issue" | "review_comment" | "review";

export interface CommentFacts {
  type: CommentKind;
  author: string | null;
  /** Result of bot detection for the author (see bots.ts). */
  isBot: boolean;
  body: string | null;
  path?: string | null;
  /** True when the commenter is the author of the pull request. */
  isPrAuthor?: boolean;
}

export interface FilterEnv {
  /** Normalized logins of every bot seen in the project, so "@cubic-dev-ai review this" can be recognised as a command. */
  knownBots: Set<string>;
}

export interface CustomRule {
  id: string;
  label: string;
  /** Regular expression, matched case-insensitively against the comment text. */
  pattern: string;
  enabled: boolean;
}

export interface NoiseConfig {
  /** Built-in rule ids the user switched off. */
  disabledBuiltins: ReadonlySet<string>;
  custom: CustomRule[];
}

export interface BuiltinRule {
  id: string;
  label: string;
  description: string;
  test: (c: CommentFacts, env: FilterEnv) => boolean;
}

export interface NoiseResult {
  substantive: boolean;
  /** Stored in comment_analysis.noise_rule: a built-in id, or `custom:<id>`. */
  ruleId: string | null;
}

// ---- text helpers ------------------------------------------------------------------

// Not \p{Emoji_Component}: it includes the ASCII digits 0-9, which would erase "+1" and "404".
const EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Modifier}‍️]/gu; // pictographs, skin tones, ZWJ, variation selector
const HAS_WORD_CHAR = /[\p{L}\p{N}]/u;

/** Lower-cased words of a comment with emoji, markdown and commit SHAs normalized away. */
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/`[0-9a-f]{7,40}`|\b[0-9a-f]{7,40}\b/g, " sha ")
    .replace(/\+1\b/g, " plusone ")
    .replace(EMOJI, " ")
    .split(/[^\p{L}\p{N}']+/u)
    .map((t) => t.replace(/^'+|'+$/g, ""))
    .filter(Boolean);
}

// Words that, on their own, carry no review content. A comment made only of these is an acknowledgement.
const ACK_STRONG = new Set([
  "lgtm", "thanks", "thank", "thx", "ty", "yes", "yep", "yeah", "yup", "agree", "agreed", "done", "fixed", "addressed",
  "resolved", "ack", "ok", "okay", "sure", "plusone", "approved", "nice", "great", "awesome", "perfect", "cool", "fine",
  "good", "shipit", "updated", "added",
]);
const ACK_FILLER = new Set([
  "looks", "to", "me", "you", "so", "much", "a", "lot", "for", "this", "that", "one", "the", "review", "catch", "in",
  "sha", "now", "will", "do", "i'll", "ill", "fix", "sounds", "ship", "it", "all", "set", "and", "good", "got", "thanks",
]);

/** True for "LGTM", "Thanks for this!", "agree, fixed", "addressed in `abc1234`"; false as soon as any other word appears. */
export function isAcknowledgement(text: string): boolean {
  const tokens = tokenize(text);
  if (tokens.length === 0 || tokens.length > 8) return false;
  if (!tokens.every((t) => ACK_STRONG.has(t) || ACK_FILLER.has(t))) return false;
  return tokens.some((t) => ACK_STRONG.has(t));
}

const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/** First word of a request to a bot, e.g. "@cubic-dev-ai review this" or "@cubic retrigger". */
const BOT_COMMAND_VERBS = /^(re-?review|review|re-?check|check|re-?trigger|trigger|re-?run|run|re-?try|retry|re-?test|scan|analy[sz]e|start|resume|summari[sz]e|ping)\b/i;

// ---- built-in rules (order = evaluation order; the first match wins) -------------------

export const BUILTIN_RULES: BuiltinRule[] = [
  {
    id: "empty",
    label: "Empty comment",
    description: "No text at all (e.g. a review submitted without a body).",
    test: (c) => !(c.body ?? "").trim(),
  },
  {
    id: "emoji-only",
    label: "Emoji or punctuation only",
    description: "Nothing but emoji, punctuation or whitespace, such as a thumbs-up.",
    test: (c) => !HAS_WORD_CHAR.test((c.body ?? "").replace(EMOJI, "")),
  },
  {
    id: "author-reply",
    label: "Reply from the PR's author",
    description:
      "Comments written by the pull request's own author, mostly answers to reviewers ('Fixed in abc123', explanations). They respond to feedback rather than give it.",
    test: (c) => c.isPrAuthor === true,
  },
  {
    id: "bot-conversation",
    label: "Bot status or summary comment",
    description:
      "A bot's comment on the PR conversation (CI results, coverage tables, 'review started', summaries). Bots' inline code comments are kept as feedback.",
    test: (c) => c.isBot && (c.type === "issue" || c.type === "review"),
  },
  {
    id: "command",
    label: "Command to a bot or CI",
    description: "Slash commands and re-run requests such as '/cla-check' or 'recheck'.",
    test: (c) => {
      const body = (c.body ?? "").trim();
      if (wordCount(body) > 12 && /^\//.test(body)) return false;
      return /^\/[a-z][\w-]*/i.test(body) || (wordCount(body) <= 4 && /^(re-?check|re-?test|re-?run( ci)?|rebase|update branch)\b/i.test(body));
    },
  },
  {
    id: "bot-command",
    label: "Request addressed to a bot",
    description: "A comment that starts by mentioning a bot seen in this project, e.g. '@cubic-dev-ai review this'.",
    test: (c, env) => {
      if (c.isBot) return false;
      const m = (c.body ?? "").match(/^\s*>?\s*@([\w-]+)/);
      if (!m) return false;
      const mention = normalizeLogin(m[1]);
      // "@cubic" is shorthand for "cubic-dev-ai": accept a prefix up to a hyphen (at least 4 letters, to avoid false hits).
      const addressesBot = [...env.knownBots].some((bot) => bot === mention || (mention.length >= 4 && bot.startsWith(`${mention}-`)));
      if (!addressesBot) return false;
      // Only a request to *do* something is a command. "@cubic why are you ignoring this deletion?" is feedback.
      const rest = (c.body ?? "").replace(/^\s*>?\s*@[\w-]+[\s,:]*/, "").replace(/^please\s+/i, "");
      return BOT_COMMAND_VERBS.test(rest);
    },
  },
  {
    id: "closing-notice",
    label: "Closing or duplicate notice",
    description: "Maintainer notes that a PR is closed, a duplicate, or superseded.",
    test: (c) => {
      const body = c.body ?? "";
      return (
        wordCount(body) <= 60 &&
        /\b(closed|closing)\b[\s\S]{0,60}\b(in favou?r of|as (a )?(duplicate|dupe|stale|obsolete|superseded|invalid)|as (it|this|we)\b|per our (contribution )?guidelines)/i.test(body)
      );
    },
  },
  {
    id: "merge-notice",
    label: "Merge or branch notice",
    description: "'Merge branch ...', 'Merged via the queue', 'This PR was merged/closed/removed from the merge queue'.",
    test: (c) =>
      /^\s*(merge (branch|pull request|remote-tracking branch)\b|merged (via|by|in|into)\b|this (pr|pull request) (was|has been) (merged|closed|removed from the merge queue))/i.test(
        c.body ?? "",
      ),
  },
  {
    id: "ack",
    label: "Acknowledgement or thanks",
    description: "'LGTM', '+1', 'Thanks!', 'Done', 'Addressed in abc1234'. Anything with other words stays, e.g. 'Thanks, but this will break X'.",
    test: (c) => isAcknowledgement(c.body ?? ""),
  },
];

export const BUILTIN_BY_ID = new Map(BUILTIN_RULES.map((r) => [r.id, r]));

/** Compile custom rules, skipping any with an invalid pattern. */
export function compileCustom(rules: CustomRule[]): { rule: CustomRule; re: RegExp }[] {
  const out: { rule: CustomRule; re: RegExp }[] = [];
  for (const rule of rules) {
    if (!rule.enabled || !rule.pattern.trim()) continue;
    try {
      out.push({ rule, re: new RegExp(rule.pattern, "i") });
    } catch {
      /* invalid patterns are ignored here; Settings validates them before saving */
    }
  }
  return out;
}

/** Decide whether a comment is substantive and, if not, which rule excluded it. */
export function evaluateNoise(
  c: CommentFacts,
  env: FilterEnv,
  cfg: NoiseConfig,
  compiled: { rule: CustomRule; re: RegExp }[] = compileCustom(cfg.custom),
): NoiseResult {
  for (const rule of BUILTIN_RULES) {
    if (cfg.disabledBuiltins.has(rule.id)) continue;
    if (rule.test(c, env)) return { substantive: false, ruleId: rule.id };
  }
  const body = c.body ?? "";
  for (const { rule, re } of compiled) if (re.test(body)) return { substantive: false, ruleId: `custom:${rule.id}` };
  return { substantive: true, ruleId: null };
}

/** Human-readable name for a stored rule id. */
export function ruleLabel(ruleId: string, custom: CustomRule[]): string {
  if (ruleId.startsWith("custom:")) return custom.find((r) => `custom:${r.id}` === ruleId)?.label || "Custom rule";
  return BUILTIN_BY_ID.get(ruleId)?.label ?? ruleId;
}
