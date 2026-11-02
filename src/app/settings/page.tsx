"use client";

import { useState } from "react";
import { toast } from "sonner";
import { NoiseSection } from "@/components/filter-settings";
import { ErrorState, Loading } from "@/components/state-views";
import { Button } from "@/components/ui/button";
import { Badge, Card, Notice } from "@/components/ui/card";
import { Field, Input, Textarea } from "@/components/ui/form";
import { api, useApi, type ClientApiError } from "@/lib/api";
import type { ConnectionResult } from "@/server/llm/connection-test";
import type { PublicSettings, SettingsUpdate } from "@/server/settings";

type Refresh = () => Promise<void>;

async function saveSettings(update: SettingsUpdate, message: string, refresh: Refresh): Promise<boolean> {
  try {
    await api("/api/settings", { method: "PUT", json: update });
    toast.success(message);
    await refresh();
    return true;
  } catch (e) {
    toast.error((e as ClientApiError).message);
    return false;
  }
}

const lines = (text: string) =>
  text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <Card className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">{title}</h2>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {children}
    </Card>
  );
}

function GithubSection({ s, refresh }: { s: PublicSettings; refresh: Refresh }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const set = s.githubToken.set;

  async function verifyAndSave() {
    setBusy(true);
    try {
      const check = await api<{ limit: number }>("/api/github/test", { method: "POST", json: { token } });
      if (await saveSettings({ githubToken: token }, `Token saved (${check.limit.toLocaleString()} requests/hour).`, refresh)) setToken("");
    } catch (e) {
      toast.error((e as ClientApiError).message);
    } finally {
      setBusy(false);
    }
  }

  async function testSaved() {
    setBusy(true);
    try {
      const r = await api<{ limit: number; remaining: number }>("/api/github/test", { method: "POST", json: {} });
      toast.success(`Token works: ${r.remaining.toLocaleString()} of ${r.limit.toLocaleString()} requests left this hour.`);
    } catch (e) {
      toast.error((e as ClientApiError).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section title="GitHub" description="Optional. Without a token the app uses GitHub's anonymous limit of 60 requests/hour per IP, which is enough for a few hundred PRs.">
      <div className="flex items-center gap-2 text-sm">
        Status: {set ? <Badge tone="success">Token set (••••{s.githubToken.last4})</Badge> : <Badge>Anonymous mode</Badge>}
      </div>
      <Field label={set ? "Replace token" : "Personal access token"} htmlFor="gh" hint="A fine-grained or classic token with read-only access to public repositories. Stored encrypted; never shown again.">
        <Input id="gh" type="password" autoComplete="off" placeholder="ghp_... or github_pat_..." value={token} onChange={(e) => setToken(e.target.value)} />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button onClick={verifyAndSave} disabled={busy || !token.trim()}>
          Verify and save
        </Button>
        {set && (
          <>
            <Button variant="outline" onClick={testSaved} disabled={busy}>
              Test saved token
            </Button>
            <Button variant="danger" disabled={busy} onClick={() => saveSettings({ githubToken: null }, "Token removed.", refresh)}>
              Remove token
            </Button>
          </>
        )}
      </div>
    </Section>
  );
}

function LlmSection({ s, refresh }: { s: PublicSettings; refresh: Refresh }) {
  const [f, setF] = useState({
    projectId: s.llm.projectId ?? "",
    location: s.llm.location ?? "",
    modelBulk: s.llm.modelBulk ?? "",
    modelStrong: s.llm.modelStrong ?? "",
    modelEmbedding: s.llm.modelEmbedding ?? "",
    credentialsPath: s.llm.credentialsPath ?? "",
  });
  const [credsJson, setCredsJson] = useState<{ name: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<ConnectionResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  async function test() {
    setTesting(true);
    setResult(null);
    setTestError(null);
    try {
      setResult(await api<ConnectionResult>("/api/llm/test", { method: "POST" }));
    } catch (e) {
      setTestError((e as ClientApiError).message);
    } finally {
      setTesting(false);
    }
  }
  const up = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const id = s.llm.credentialsJson;

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) setCredsJson({ name: file.name, text: await file.text() });
  }

  async function save() {
    setBusy(true);
    const orNull = (v: string) => v.trim() || null;
    await saveSettings(
      {
        llm: {
          projectId: orNull(f.projectId),
          location: orNull(f.location),
          modelBulk: orNull(f.modelBulk),
          modelStrong: orNull(f.modelStrong),
          modelEmbedding: orNull(f.modelEmbedding),
          credentialsPath: orNull(f.credentialsPath),
          ...(credsJson ? { credentialsJson: credsJson.text } : {}),
        },
      },
      "LLM settings saved.",
      refresh,
    );
    setCredsJson(null);
    setBusy(false);
  }

  return (
    <Section title="LLM (Gemini on Vertex AI)" description="Used for taxonomy discovery, classification, clustering and artifact generation. Model IDs and region must be ones your GCP project can use.">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="GCP project ID" htmlFor="llm-project">
          <Input id="llm-project" value={f.projectId} onChange={up("projectId")} placeholder={id.projectId ?? "my-gcp-project"} />
        </Field>
        <Field label="Location / region" htmlFor="llm-loc">
          <Input id="llm-loc" value={f.location} onChange={up("location")} placeholder="us-central1" />
        </Field>
        <Field label="Bulk model (classification)" htmlFor="llm-bulk" hint="A fast, inexpensive model.">
          <Input id="llm-bulk" value={f.modelBulk} onChange={up("modelBulk")} placeholder="gemini-2.5-flash" />
        </Field>
        <Field label="Strong model (taxonomy, generation)" htmlFor="llm-strong">
          <Input id="llm-strong" value={f.modelStrong} onChange={up("modelStrong")} placeholder="gemini-2.5-pro" />
        </Field>
        <Field label="Embedding model (clustering)" htmlFor="llm-embed">
          <Input id="llm-embed" value={f.modelEmbedding} onChange={up("modelEmbedding")} placeholder="gemini-embedding-001" />
        </Field>
      </div>

      <div className="space-y-3 rounded-xl bg-muted p-4">
        <div className="text-sm font-medium">Service-account credentials</div>
        <div className="text-sm text-muted-foreground">
          {id.set ? (
            <>
              Uploaded key for <strong>{id.clientEmail}</strong> (project {id.projectId}). The private key is stored encrypted and never shown.
            </>
          ) : (
            "Provide the key file by path (read by the server) or upload the JSON."
          )}
        </div>
        <Field label="Path on this machine" htmlFor="llm-path" hint="Also honoured: the GOOGLE_APPLICATION_CREDENTIALS environment variable.">
          <Input id="llm-path" value={f.credentialsPath} onChange={up("credentialsPath")} placeholder="./secrets/service-account.json" />
        </Field>
        <Field label={id.set ? "Replace uploaded JSON" : "Or upload the JSON key"} htmlFor="llm-json">
          <input id="llm-json" type="file" accept="application/json,.json" onChange={onFile} className="text-sm" />
        </Field>
        {credsJson && <p className="text-xs text-muted-foreground">Ready to save: {credsJson.name}</p>}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={save} disabled={busy}>
          Save LLM settings
        </Button>
        <Button variant="outline" onClick={test} disabled={testing}>
          {testing ? "Testing..." : "Test connection"}
        </Button>
        <span className="text-xs text-muted-foreground">Save first; the test uses the saved settings and costs a fraction of a cent.</span>
      </div>

      {testError && (
        <Notice tone="danger" className="text-sm">
          {testError}
        </Notice>
      )}
      {result && (
        <div className="space-y-2 rounded-xl bg-muted p-4 text-sm">
          <div className="font-medium">
            {result.ok ? "Connected" : "Some checks failed"} · project {result.projectId} · {result.location} · {result.clientEmail}
          </div>
          <ul className="space-y-1.5">
            {result.checks.map((c) => (
              <li key={c.name} className="flex flex-wrap items-start gap-2">
                {c.ok ? <Badge tone="success">OK</Badge> : <Badge tone="danger">Failed</Badge>}
                <span>
                  {c.name} <span className="text-muted-foreground">({c.model}{c.ok ? `, ${(c.ms / 1000).toFixed(1)}s` : ""})</span>
                  {c.error && <span className="block text-danger">{c.error}</span>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Section>
  );
}

function BotSection({ s, refresh }: { s: PublicSettings; refresh: Refresh }) {
  const [patterns, setPatterns] = useState(s.botPatterns.join("\n"));
  const [allow, setAllow] = useState(s.botAllowList.join("\n"));
  return (
    <Section title="Bot and AI detection" description="Comments from authors matching these patterns (case-insensitive substring of the login) are flagged as AI/bot, in addition to GitHub's own Bot account type.">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Login patterns (one per line)" htmlFor="bot-patterns">
          <Textarea id="bot-patterns" value={patterns} onChange={(e) => setPatterns(e.target.value)} />
        </Field>
        <Field label="Always treat as human (one login per line)" htmlFor="bot-allow" hint="Overrides the patterns, e.g. a person whose login contains 'copilot'.">
          <Textarea id="bot-allow" value={allow} onChange={(e) => setAllow(e.target.value)} />
        </Field>
      </div>
      <Button onClick={() => saveSettings({ botPatterns: lines(patterns), botAllowList: lines(allow) }, "Bot detection settings saved.", refresh)}>Save</Button>
    </Section>
  );
}

function BudgetSection({ s, refresh }: { s: PublicSettings; refresh: Refresh }) {
  const [cap, setCap] = useState(String(s.budgetCapUsd));
  const n = Number(cap);
  const invalid = !(n > 0) || n > 100000;
  return (
    <Section title="LLM budget cap" description="Classification and generation stop (and ask you to continue) when the estimated or actual spend would exceed this amount per project.">
      <Field label="Cap (USD)" htmlFor="cap" hint={invalid ? <span className="text-danger">Enter an amount greater than 0.</span> : undefined}>
        <Input id="cap" className="max-w-40" inputMode="decimal" value={cap} onChange={(e) => setCap(e.target.value)} aria-invalid={invalid} />
      </Field>
      <Button disabled={invalid} onClick={() => saveSettings({ budgetCapUsd: n }, "Budget cap saved.", refresh)}>
        Save
      </Button>
    </Section>
  );
}

export default function SettingsPage() {
  const { data, error, loading, refresh } = useApi<PublicSettings>("/api/settings");

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Settings</h1>
      <Notice tone="info">Secrets are encrypted on the server and are never sent back to your browser.</Notice>
      {loading && !data ? (
        <Loading />
      ) : error && !data ? (
        <ErrorState error={error} onRetry={refresh} title="Couldn't load settings" />
      ) : data ? (
        <>
          <GithubSection s={data} refresh={refresh} />
          <LlmSection s={data} refresh={refresh} />
          <BotSection s={data} refresh={refresh} />
          <NoiseSection s={data} refresh={refresh} />
          <BudgetSection s={data} refresh={refresh} />
        </>
      ) : null}
    </div>
  );
}
