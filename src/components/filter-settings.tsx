"use client";

import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge, Card } from "@/components/ui/card";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { api, type ClientApiError } from "@/lib/api";
import { BUILTIN_RULES } from "@/server/filter/rules";
import type { TestResult } from "@/server/filter/service";
import type { PublicSettings, SettingsUpdate } from "@/server/settings";

type Refresh = () => Promise<void>;
type Rule = PublicSettings["noiseRules"][number];

async function save(update: SettingsUpdate, message: string, refresh: Refresh) {
  try {
    await api("/api/settings", { method: "PUT", json: update });
    toast.success(message);
    await refresh();
  } catch (e) {
    toast.error((e as ClientApiError).message);
  }
}

const regexError = (p: string) => {
  try {
    new RegExp(p, "i");
    return null;
  } catch {
    return "Not a valid regular expression";
  }
};

/** Built-in rule toggles plus user-defined regex rules. Takes effect the next time the Filter step runs. */
export function NoiseSection({ s, refresh }: { s: PublicSettings; refresh: Refresh }) {
  const [rules, setRules] = useState<Rule[]>(s.noiseRules);
  const [disabled, setDisabled] = useState<string[]>(s.noiseBuiltinDisabled);
  const invalid = rules.some((r) => !r.pattern.trim() || regexError(r.pattern));
  const update = (i: number, patch: Partial<Rule>) => setRules(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <div className="space-y-6">
      <Card className="space-y-4">
        <div>
          <h2 className="text-lg font-semibold">Noise filter rules</h2>
          <p className="text-sm text-muted-foreground">
            Comments matching an enabled rule are treated as non-substantive and are not sent to the LLM. Changes apply the next time you run the Filter step.
          </p>
        </div>

        <div>
          <h3 className="mb-2 text-sm font-medium">Built-in rules</h3>
          <ul className="divide-y divide-border rounded-xl border border-border">
            {BUILTIN_RULES.map((r) => (
              <li key={r.id} className="flex items-start gap-3 px-4 py-3">
                <input
                  id={`builtin-${r.id}`}
                  type="checkbox"
                  className="mt-1 size-4 accent-black"
                  checked={!disabled.includes(r.id)}
                  onChange={(e) => setDisabled(e.target.checked ? disabled.filter((d) => d !== r.id) : [...disabled, r.id])}
                />
                <label htmlFor={`builtin-${r.id}`} className="cursor-pointer text-sm">
                  <span className="font-medium">{r.label}</span>
                  <span className="block text-muted-foreground">{r.description}</span>
                </label>
              </li>
            ))}
          </ul>
        </div>

        <div>
          <h3 className="mb-2 text-sm font-medium">Your own rules</h3>
          <p className="mb-2 text-xs text-muted-foreground">Case-insensitive regular expressions matched against the comment text, after the built-in rules.</p>
          {rules.length === 0 && <p className="text-sm text-muted-foreground">No custom rules yet.</p>}
          <ul className="space-y-3">
            {rules.map((r, i) => {
              const err = r.pattern ? regexError(r.pattern) : null;
              return (
                <li key={r.id} className="grid items-start gap-2 sm:grid-cols-[1fr_2fr_auto_auto]">
                  <Input aria-label="Rule name" placeholder="Name" value={r.label} onChange={(e) => update(i, { label: e.target.value })} />
                  <div>
                    <Input aria-label="Pattern" className="font-mono" placeholder="^wip\b" value={r.pattern} onChange={(e) => update(i, { pattern: e.target.value })} aria-invalid={!!err} />
                    {err && <p className="mt-1 text-xs text-danger">{err}</p>}
                  </div>
                  <label className="flex h-10 items-center gap-2 text-sm">
                    <input type="checkbox" className="size-4 accent-black" checked={r.enabled} onChange={(e) => update(i, { enabled: e.target.checked })} /> On
                  </label>
                  <Button variant="ghost" size="icon" aria-label="Remove rule" onClick={() => setRules(rules.filter((_, j) => j !== i))}>
                    <Trash2 className="size-4" />
                  </Button>
                </li>
              );
            })}
          </ul>
          <Button variant="outline" size="sm" className="mt-3" onClick={() => setRules([...rules, { id: crypto.randomUUID(), label: "", pattern: "", enabled: true }])}>
            <Plus className="size-4" /> Add rule
          </Button>
        </div>

        <Button
          disabled={invalid}
          onClick={() => save({ noiseRules: rules.map((r) => ({ ...r, label: r.label.trim() || r.pattern })), noiseBuiltinDisabled: disabled }, "Noise rules saved.", refresh)}
        >
          Save noise rules
        </Button>
      </Card>

      <TryIt rules={rules} disabled={disabled} />
    </div>
  );
}

/** Run one hypothetical comment through the bot and noise rules, using the rules as currently edited. */
function TryIt({ rules, disabled }: { rules: Rule[]; disabled: string[] }) {
  const [login, setLogin] = useState("");
  const [authorType, setAuthorType] = useState<"User" | "Bot">("User");
  const [type, setType] = useState<"review_comment" | "issue" | "review">("review_comment");
  const [body, setBody] = useState("");
  const [isPrAuthor, setIsPrAuthor] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);
  const [busy, setBusy] = useState(false);

  async function test() {
    setBusy(true);
    try {
      setResult(
        await api<TestResult>("/api/filter/test", {
          method: "POST",
          json: { login: login || null, authorType, type, body, isPrAuthor, custom: rules.filter((r) => r.pattern && !regexError(r.pattern)), disabledBuiltins: disabled },
        }),
      );
    } catch (e) {
      toast.error((e as ClientApiError).message);
    } finally {
      setBusy(false);
    }
  }

  const why = result
    ? { "allow-list": "is on your always-human list", "account-type": "is a GitHub bot account", pattern: `matches the pattern "${result.bot.pattern}"`, human: "isn't a bot" }[result.bot.reason]
    : "";

  return (
    <Card className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">Try it</h2>
        <p className="text-sm text-muted-foreground">
          See how a comment would be treated. Uses the noise rules as you&apos;ve edited them above (saved or not) and your saved bot settings.
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Author login" htmlFor="try-login">
          <Input id="try-login" placeholder="e.g. cubic-dev-ai[bot]" value={login} onChange={(e) => setLogin(e.target.value)} />
        </Field>
        <Field label="GitHub account type" htmlFor="try-atype">
          <Select id="try-atype" value={authorType} onChange={(e) => setAuthorType(e.target.value as "User" | "Bot")}>
            <option value="User">User</option>
            <option value="Bot">Bot</option>
          </Select>
        </Field>
        <Field label="Where it was posted" htmlFor="try-type">
          <Select id="try-type" value={type} onChange={(e) => setType(e.target.value as typeof type)}>
            <option value="review_comment">Inline on the code</option>
            <option value="issue">PR conversation</option>
            <option value="review">Review summary</option>
          </Select>
        </Field>
      </div>
      <Field label="Comment text" htmlFor="try-body">
        <Textarea id="try-body" className="font-sans" value={body} onChange={(e) => setBody(e.target.value)} placeholder="Thanks, but this will break X" />
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" className="size-4 accent-black" checked={isPrAuthor} onChange={(e) => setIsPrAuthor(e.target.checked)} />
        Written by the pull request&apos;s author
      </label>
      <Button variant="outline" onClick={test} disabled={busy}>
        Test
      </Button>
      {result && (
        <div className="space-y-2 rounded-xl bg-muted p-4 text-sm">
          <div>
            Author: {result.bot.isBot ? <Badge tone="warning">Bot / AI</Badge> : <Badge>Human</Badge>} <span className="text-muted-foreground">{login ? `${login} ${why}` : "no login given"}</span>
          </div>
          <div>
            Comment:{" "}
            {result.noise.substantive ? (
              <Badge tone="success">Kept for analysis</Badge>
            ) : (
              <>
                <Badge tone="danger">Excluded</Badge> <span className="text-muted-foreground">by &ldquo;{result.noise.label}&rdquo;</span>
              </>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}
