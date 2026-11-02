// Logger that redacts registered secret values and credential-looking fragments.
const secretValues = new Set<string>();

export function registerSecret(value: string | null | undefined): void {
  if (value && value.length >= 6) secretValues.add(value);
}

const PATTERNS: RegExp[] = [
  /(authorization["']?\s*[:=]\s*["']?)(bearer|token)\s+[^\s"']+/gi,
  /gh[pousr]_[A-Za-z0-9]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

export function redact(text: string): string {
  let out = text;
  for (const secret of secretValues) out = out.split(secret).join("[REDACTED]");
  for (const re of PATTERNS) out = out.replace(re, (m, p1) => (p1 ? `${p1}[REDACTED]` : "[REDACTED]"));
  return out;
}

function format(args: unknown[]): string {
  return redact(
    args
      .map((a) => (a instanceof Error ? (a.stack ?? a.message) : typeof a === "string" ? a : JSON.stringify(a)))
      .join(" "),
  );
}

export const logger = {
  info: (...args: unknown[]) => console.log(`[info] ${format(args)}`),
  warn: (...args: unknown[]) => console.warn(`[warn] ${format(args)}`),
  error: (...args: unknown[]) => console.error(`[error] ${format(args)}`),
};
