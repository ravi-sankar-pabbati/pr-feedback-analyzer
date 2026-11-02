/**
 * Redaction applied to every comment and diff hunk before it is sent to the LLM provider (PRD privacy NFR).
 * Replace the redactor with `setRedactor` to plug in a stricter policy.
 */
export type Redactor = (text: string) => string;

const PATTERNS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED PRIVATE KEY]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED AWS KEY]"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, "[REDACTED GITHUB TOKEN]"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "[REDACTED GITHUB TOKEN]"],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, "[REDACTED GOOGLE API KEY]"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g, "[REDACTED SLACK TOKEN]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[REDACTED JWT]"],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/g, "$1 [REDACTED]"],
  // key = "value" assignments with a secret-looking name
  [/((?:api[_-]?key|secret|token|passwd|password|private[_-]?key)["']?\s*[:=]\s*["']?)[A-Za-z0-9_\-./+=]{12,}/gi, "$1[REDACTED]"],
  [/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g, "[email]"],
];

export const defaultRedactor: Redactor = (text) => PATTERNS.reduce((acc, [re, to]) => acc.replace(re, to), text);

let redactor: Redactor = defaultRedactor;
export const setRedactor = (r: Redactor) => {
  redactor = r;
};
export const redactForLlm: Redactor = (text) => redactor(text);
