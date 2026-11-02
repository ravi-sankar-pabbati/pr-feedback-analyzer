"use client";

import { Download, Play, Undo2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useProject } from "@/components/project-context";
import { EmptyState, ErrorState, Loading } from "@/components/state-views";
import { Button } from "@/components/ui/button";
import { Badge, Card, Notice, ProgressBar, Stat } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/form";
import { api, useApi, type ClientApiError } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { AgreementResult, BlindItem, Progress, SkillRatingSummary, ValidationKind } from "@/server/validation/service";

interface Check {
  kind: ValidationKind;
  progress: Progress;
  next: BlindItem | null;
  results: AgreementResult;
  categories: string[];
}

const pct = (n: number | null | undefined) => (n == null ? "-" : `${(n * 100).toFixed(0)}%`);
type Tab = ValidationKind | "skills";

export default function ValidationPage() {
  const { project } = useProject();
  const [tab, setTab] = useState<Tab>("category");
  const classified = project.pipeline.find((s) => s.key === "classify")?.status === "done";

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Validation</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">
          Measure how far to trust the results. You label a random sample of comments <em>without seeing the system&apos;s answer</em>, then the app shows how often you agree. These answers are kept separate from your
          corrections in the Explorer, so they cannot bias the measurement.
        </p>
      </div>
      <div className="flex flex-wrap gap-2" role="tablist">
        {(
          [
            ["category", "Category accuracy"],
            ["bot", "AI / bot detection"],
            ["skills", "Skill file ratings"],
          ] as [Tab, string][]
        ).map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={cn("rounded-full border px-4 py-1.5 text-sm", tab === k ? "border-accent bg-accent-soft font-medium text-accent" : "border-border hover:bg-muted")}>
            {label}
          </button>
        ))}
        <Link href={`/projects/${project.id}/acceptance`} className="ml-auto self-center text-sm font-medium text-accent hover:underline">
          Open the acceptance checklist
        </Link>
      </div>
      {tab === "skills" ? <Ratings projectId={project.id} /> : <Sample key={tab} projectId={project.id} kind={tab} ready={classified || tab === "bot"} />}
    </div>
  );
}

function Sample({ projectId, kind, ready }: { projectId: number; kind: ValidationKind; ready: boolean }) {
  const { data, error, loading, refresh } = useApi<Check>(`/api/projects/${projectId}/validation?kind=${kind}`);
  const [size, setSize] = useState(kind === "category" ? "100" : "50");
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState(false);

  async function call(fn: () => Promise<unknown>, ok?: string) {
    setBusy(true);
    try {
      await fn();
      if (ok) toast.success(ok);
      await refresh();
    } catch (e) {
      toast.error((e as ClientApiError).message);
    } finally {
      setBusy(false);
    }
  }

  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorState error={error} onRetry={refresh} title="Couldn't load the validation sample" />;
  if (!data) return null;
  const { progress, next, results } = data;

  if (!ready) {
    return (
      <EmptyState
        title="Classify the comments first"
        description="There is nothing to check until comments have categories."
        action={
          <Link href={`/projects/${projectId}/classify`}>
            <Button size="sm">Go to Classify</Button>
          </Link>
        }
      />
    );
  }

  const n = Number(size);
  const sizeOk = Number.isInteger(n) && n >= 5 && n <= 500;
  const draw = (
    <div className="flex flex-wrap items-end gap-3">
      <Field label="Sample size" htmlFor={`size-${kind}`} hint={sizeOk ? undefined : <span className="text-danger">A whole number from 5 to 500.</span>}>
        <Input id={`size-${kind}`} className="w-28" inputMode="numeric" value={size} onChange={(e) => setSize(e.target.value)} aria-invalid={!sizeOk} />
      </Field>
      <Button disabled={busy || !sizeOk} onClick={() => call(() => api(`/api/projects/${projectId}/validation`, { method: "POST", json: { kind, size: n } }), "New sample drawn")}>
        <Play className="size-4" /> {progress.batch ? "Draw a new sample" : "Start a sample"}
      </Button>
    </div>
  );

  if (progress.batch === 0) {
    return (
      <Card className="space-y-4">
        <h2 className="text-lg font-semibold">{kind === "category" ? "Check the categories" : "Check the AI / bot flags"}</h2>
        <p className="max-w-2xl text-sm text-muted-foreground">
          {kind === "category"
            ? "You will see random comments one at a time, with the code they were left on, and pick the category you think fits. The target is at least 80% agreement over 100 comments."
            : "You will see random comments that the system marked as written by an AI or bot, with the account name, and say whether that is right. The target is at least 95% (precision)."}
        </p>
        {draw}
      </Card>
    );
  }

  const finished = next === null;
  return (
    <div className="space-y-4">
      <Card className="space-y-2">
        <div className="flex items-center justify-between text-sm">
          <span className="font-medium">
            Sample {progress.batch}: {progress.labelled} of {progress.total} answered{progress.skipped ? ` (${progress.skipped} skipped)` : ""}
          </span>
          {(finished || force) && (
            <a href={`/api/projects/${projectId}/validation/export?kind=${kind}`}>
              <Button variant="outline" size="sm">
                <Download className="size-4" /> Export CSV
              </Button>
            </a>
          )}
        </div>
        <ProgressBar percent={progress.total ? (progress.labelled / progress.total) * 100 : 0} tone={finished ? "success" : "accent"} />
      </Card>

      {next ? (
        <>
          <Item kind={kind} item={next} categories={data.categories} busy={busy} onAnswer={(value) => call(() => api(`/api/projects/${projectId}/validation/label`, { method: "POST", json: { sampleId: next.sampleId, value } }))} />
          <div className="flex items-center justify-between text-sm text-muted-foreground">
            <span>Results stay hidden until you finish, so they cannot influence your answers.</span>
            <button className="underline" onClick={() => setForce(!force)}>
              {force ? "Hide partial results" : "Show partial results"}
            </button>
          </div>
        </>
      ) : (
        <Notice tone="success">Every item in this sample has been answered.</Notice>
      )}

      {(finished || force) && <Results r={results} />}
      {finished && (
        <Card className="space-y-3">
          <h3 className="font-semibold">Check again</h3>
          <p className="text-sm text-muted-foreground">A new sample replaces this one in the results (the old answers stay in the database).</p>
          {draw}
        </Card>
      )}
    </div>
  );
}

function Item({ kind, item, categories, busy, onAnswer }: { kind: ValidationKind; item: BlindItem; categories: string[]; busy: boolean; onAnswer: (v: string | null) => void }) {
  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <span>PR #{item.prNumber}</span>
        {item.path ? <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{item.path}</code> : <span>PR conversation</span>}
        {item.author && (
          <span>
            by <span className="font-medium text-foreground">{item.author}</span>
          </span>
        )}
        {item.url && (
          <a href={item.url} target="_blank" rel="noreferrer" className="ml-auto text-accent hover:underline">
            Open on GitHub
          </a>
        )}
      </div>
      <p className="whitespace-pre-wrap break-words rounded-lg bg-muted/50 px-4 py-3 text-sm">{item.body || "(no text)"}</p>
      {item.diffHunk && (
        <pre className="max-h-56 overflow-auto rounded-lg border border-border bg-muted/40 p-3 font-mono text-xs leading-5">
          {item.diffHunk
            .split("\n")
            .slice(-12)
            .map((l, i) => (
              <div key={i} className={cn(l.startsWith("+") && "bg-green-100/70 text-green-900", l.startsWith("-") && "bg-danger-bg/70 text-danger")}>
                {l || " "}
              </div>
            ))}
        </pre>
      )}
      {kind === "category" ? (
        <div>
          <p className="mb-2 text-sm font-medium">Which category fits best?</p>
          <div className="flex flex-wrap gap-2">
            {categories.map((c) => (
              <Button key={c} variant="outline" size="sm" disabled={busy} onClick={() => onAnswer(c)}>
                {c}
              </Button>
            ))}
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => onAnswer(null)}>
              Can&apos;t tell (skip)
            </Button>
          </div>
        </div>
      ) : (
        <div>
          <p className="mb-2 text-sm font-medium">
            Is <span className="font-semibold">{item.author}</span> an AI reviewer or bot?
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={busy} onClick={() => onAnswer("bot")}>
              Yes, an AI / bot
            </Button>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => onAnswer("human")}>
              No, a person
            </Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => onAnswer(null)}>
              Can&apos;t tell (skip)
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}

function Results({ r }: { r: AgreementResult }) {
  const label = r.kind === "category" ? "Agreement" : "Precision";
  const target = r.kind === "category" ? 80 : 95;
  if (r.counted === 0) return <Notice tone="info">Nothing answered yet.</Notice>;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={label} value={pct(r.agreement)} />
        <Stat label="Agreed" value={`${r.agreed} of ${r.counted}`} />
        <Stat label="95% range" value={`${pct(r.interval?.low)}-${pct(r.interval?.high)}`} />
        <Stat label={`Target ${target}%`} value={r.meetsTarget ? "Met" : "Not met"} />
      </div>
      {r.counted < 100 && r.kind === "category" && <Notice tone="warning">Only {r.counted} answered. The target is defined on 100 comments, and a small sample gives a wide range.</Notice>}
      {r.kind === "category" && r.perCategory.length > 0 && (
        <Card className="space-y-2">
          <h3 className="font-semibold">By the category the system chose</h3>
          <table className="w-full text-left text-sm">
            <thead className="text-muted-foreground">
              <tr>
                <th className="py-1 font-medium">Category</th>
                <th className="py-1 font-medium">Checked</th>
                <th className="py-1 font-medium">Agreed</th>
                <th className="py-1 font-medium">Agreement</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {r.perCategory.map((c) => (
                <tr key={c.category}>
                  <td className="py-1.5">{c.category}</td>
                  <td>{c.n}</td>
                  <td>{c.agreed}</td>
                  <td className={cn(c.agreement < 0.6 && "font-medium text-danger")}>{pct(c.agreement)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {r.confusions.length > 0 && (
        <Card className="space-y-2">
          <h3 className="font-semibold">Most common disagreements</h3>
          <ul className="space-y-1 text-sm">
            {r.confusions.map((c) => (
              <li key={`${c.model}-${c.human}`}>
                <Badge>{c.model}</Badge> <span className="text-muted-foreground">system, you said</span> <Badge tone="info">{c.human}</Badge> <span className="text-muted-foreground">× {c.count}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {r.kind === "bot" && r.falsePositiveAuthors.length > 0 && (
        <Card className="space-y-2">
          <h3 className="font-semibold">Accounts wrongly flagged as AI</h3>
          <p className="text-sm text-muted-foreground">
            {r.falsePositiveAuthors.map((a) => `${a.author} (${a.count})`).join(", ")}. If these are people, change the bot patterns or the allow-list in Settings.
          </p>
        </Card>
      )}
    </div>
  );
}

function Ratings({ projectId }: { projectId: number }) {
  const { data, error, loading, refresh } = useApi<SkillRatingSummary>(`/api/projects/${projectId}/validation/ratings`);
  const [reviewer, setReviewer] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setReviewer(localStorage.getItem("prfa.reviewer") ?? ""), 0);
    return () => clearTimeout(t);
  }, []);

  async function rate(slug: string, rating: string | null) {
    if (reviewer.trim().length < 2) {
      toast.error("Enter your name first.");
      return;
    }
    try {
      if (rating === null) await api(`/api/projects/${projectId}/validation/ratings`, { method: "DELETE", json: { slug, reviewer } });
      else await api(`/api/projects/${projectId}/validation/ratings`, { method: "POST", json: { slug, reviewer, rating } });
      await refresh();
    } catch (e) {
      toast.error((e as ClientApiError).message);
    }
  }

  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorState error={error} onRetry={refresh} title="Couldn't load the ratings" />;
  if (!data) return null;
  if (data.totalSkills === 0) {
    return (
      <EmptyState
        title="No skill files yet"
        description="Generate the files first, then have two or more reviewers rate each one."
        action={
          <Link href={`/projects/${projectId}/generate`}>
            <Button size="sm">Go to Generate</Button>
          </Link>
        }
      />
    );
  }

  const mine = (s: SkillRatingSummary["skills"][number]) => s.ratings.find((r) => r.reviewer.toLowerCase() === reviewer.trim().toLowerCase())?.rating;
  const OPTIONS = [
    ["usable", "Usable"],
    ["minor_edits", "Minor edits"],
    ["unusable", "Unusable"],
  ] as const;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Usable share" value={pct(data.usableShare)} />
        <Stat label="Passing files" value={`${data.passing} of ${data.totalSkills}`} />
        <Stat label="Files with 2+ reviewers" value={`${data.assessed} of ${data.totalSkills}`} />
        <Stat label="Target 70%" value={data.meetsTarget === null ? "-" : data.meetsTarget ? "Met" : "Not met"} />
      </div>
      <Notice tone="info">A file passes when at least two reviewers rated it and every one of them chose Usable or Minor edits. Files nobody has rated yet count against the 70% target.</Notice>
      <Card className="max-w-sm">
        <Field label="Your name (as the reviewer)" htmlFor="reviewer">
          <Input
            id="reviewer"
            value={reviewer}
            onChange={(e) => {
              setReviewer(e.target.value);
              localStorage.setItem("prfa.reviewer", e.target.value);
            }}
          />
        </Field>
      </Card>
      <Card className="divide-y divide-border p-0">
        {data.skills.map((s) => (
          <div key={s.slug} className="flex flex-wrap items-center gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="truncate font-mono text-sm">{s.slug}</div>
              <div className="text-xs text-muted-foreground">
                {s.ratings.length ? s.ratings.map((r) => `${r.reviewer}: ${r.rating.replace("_", " ")}`).join(" · ") : "not rated"}
                {s.passes === true && " · passes"}
                {s.passes === false && " · does not pass"}
              </div>
            </div>
            <div className="flex gap-1.5">
              {OPTIONS.map(([v, l]) => (
                <Button key={v} size="sm" variant={mine(s) === v ? "primary" : "outline"} onClick={() => rate(s.slug, mine(s) === v ? null : v)}>
                  {l}
                </Button>
              ))}
            </div>
            <Link href={`/projects/${projectId}/artifacts`} className="text-xs text-accent hover:underline">
              Read it
            </Link>
          </div>
        ))}
      </Card>
      <p className="flex items-center gap-1 text-xs text-muted-foreground">
        <Undo2 className="size-3" /> Click your choice again to remove it.
      </p>
    </div>
  );
}
