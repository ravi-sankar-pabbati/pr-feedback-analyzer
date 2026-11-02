/**
 * Clean boilerplate that review bots embed in comments:
 *  - HTML comments such as `<!-- cubic:v=... -->` (hidden markers), and
 *  - collapsed "Prompt for AI agents" blocks (instructions for another AI, not part of the review).
 * Both are noise for readers and a waste of tokens for the LLM. Handles blocks truncated before their closing tag.
 */
export function stripHtmlComments(text: string): string {
  return text
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<details>\s*<summary>\s*Prompt for AI agents?\s*<\/summary>[\s\S]*?(?:<\/details>|$)/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Clean, then shorten to at most `max` characters for display. */
export function cleanSnippet(text: string, max: number): string {
  const cleaned = stripHtmlComments(text);
  return cleaned.length > max ? `${cleaned.slice(0, max)}...` : cleaned;
}

const STATUS_LINE = /^\s*(?:[✅☑✔]️?\s*)?(?:Addressed|Fixed|Resolved) in\b/i;
const BOT_FOOTER = /^\s*(?:Fix with|React with|Was this helpful)/i;

/**
 * Reduce a bot comment to what a reader or a generated skill should quote: drops remaining HTML (links to "fix" buttons,
 * picture/source tags, including one cut off by truncation), "Addressed in <commit>" status lines and extra blank lines.
 */
export function plainReviewText(text: string): string {
  return stripHtmlComments(text)
    .replace(/<[a-zA-Z/][^>]*>/g, "")
    .replace(/<[a-zA-Z/][^>]*$/, "")
    .split("\n")
    .filter((l) => !STATUS_LINE.test(l) && !BOT_FOOTER.test(l))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

