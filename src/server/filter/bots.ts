export interface BotConfig {
  /** Case-insensitive substrings of a login that mark it as a bot/AI reviewer (e.g. "[bot]", "copilot"). */
  patterns: string[];
  /** Logins that are always treated as human, even if they match a pattern or have GitHub's Bot account type. */
  allowList: string[];
}

export const DEFAULT_BOT_PATTERNS = ["[bot]", "copilot", "coderabbit", "sonar"];

export type BotReason = "allow-list" | "account-type" | "pattern" | "human";

export interface BotDecision {
  isBot: boolean;
  reason: BotReason;
  /** The pattern that matched, when reason is "pattern". */
  pattern?: string;
}

/**
 * Decide whether a comment author is a bot/AI reviewer. Order matters:
 * allow-list (always human) > GitHub account type "Bot" > login pattern > human.
 *
 * Known limitation: AI reviewers that comment through a human's own token look like that human and cannot be detected.
 */
export function classifyBot(author: string | null, authorType: string | null, cfg: BotConfig): BotDecision {
  const login = (author ?? "").toLowerCase();
  if (login && cfg.allowList.some((a) => a.toLowerCase() === login)) return { isBot: false, reason: "allow-list" };
  if (authorType === "Bot") return { isBot: true, reason: "account-type" };
  if (login) {
    const hit = cfg.patterns.find((p) => p.trim() && login.includes(p.trim().toLowerCase()));
    if (hit) return { isBot: true, reason: "pattern", pattern: hit };
  }
  return { isBot: false, reason: "human" };
}

/** `cubic-dev-ai[bot]` and the `@cubic-dev-ai` mention used to address it refer to the same account. */
export function normalizeLogin(login: string): string {
  return login.toLowerCase().replace(/\[bot\]$/, "");
}
