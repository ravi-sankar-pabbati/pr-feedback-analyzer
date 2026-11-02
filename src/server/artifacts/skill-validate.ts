/** Dependency-free so the browser editor can validate as you type with exactly the rules the server applies. */

export const REQUIRED_SECTIONS = ["When to apply", "What to flag", "What good looks like", "Example violations", "Evidence"] as const;

/** Structural check of a SKILL.md (generated or hand-edited). Returns the problems found; empty means valid. */
export function validateSkillMarkdown(md: string): string[] {
  const problems: string[] = [];
  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(md);
  if (!fm) {
    problems.push("Missing the frontmatter block (--- ... ---) at the top.");
  } else {
    const name = /^name:\s*(.+)$/m.exec(fm[1])?.[1]?.trim();
    const desc = /^description:\s*(.+)$/m.exec(fm[1])?.[1]?.trim();
    if (!name) problems.push("Frontmatter is missing `name`.");
    else if (!/^review-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) problems.push("`name` should look like review-<category-slug> (lowercase letters, digits, hyphens).");
    if (!desc) problems.push("Frontmatter is missing a one-line `description`.");
  }
  const body = fm ? md.slice(fm[0].length) : md;
  for (const section of REQUIRED_SECTIONS) {
    const m = new RegExp(`^##\\s+${section}\\s*$`, "im").exec(body);
    if (!m) {
      problems.push(`Missing the "## ${section}" section.`);
      continue;
    }
    const after = body.slice(m.index + m[0].length);
    const next = after.search(/^##\s/m);
    if (!(next === -1 ? after : after.slice(0, next)).trim()) problems.push(`The "## ${section}" section is empty.`);
  }
  return problems;
}
