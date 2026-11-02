"use client";

import { ChevronDown, ChevronRight, ExternalLink, Layers, Play } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { useProject } from "@/components/project-context";
import { EmptyState, ErrorState, Loading } from "@/components/state-views";
import { Stepper } from "@/components/stepper";
import { Button } from "@/components/ui/button";
import { Badge, Card, Notice, ProgressBar, Stat } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form";
import { api, useApi, type ClientApiError } from "@/lib/api";
import { useJob } from "@/lib/use-job";
import { cn } from "@/lib/utils";
import type { ClusterDetail, ClusterSummary } from "@/server/cluster/queries";
import type { ClusterEstimate, ClusterParams } from "@/server/cluster/service";
import type { JobView } from "@/server/jobs/view";
import type { BudgetStatus } from "@/server/llm/usage";

interface ClusterStatus {
  job: JobView | null;
  state: { clusters: number; stale: boolean };
  params: ClusterParams;
  budget: BudgetStatus;
}

const money = (n: number) => `$${n < 0.01 ? n.toFixed(4) : n.toFixed(2)}`;

export default function ClusterPage() {
  const { project, refresh: refreshProject } = useProject();
  const step = project.pipeline.find((s) => s.key === "cluster")!;
  const locked = step.status === "locked";
  const active = step.status === "running";
  const paused = step.status === "paused";

  const status = useApi<ClusterStatus>(locked ? null : `/api/projects/${project.id}/cluster`, { pollMs: active ? 2500 : undefined });
  const list = useApi<{ clusters: ClusterSummary[] }>(locked ? null : `/api/projects/${project.id}/clusters`);
  const s = status.data;

  async function changed() {
    await Promise.all([status.refresh(), list.refresh(), refreshProject()]);
  }

  return (
    <div className="space-y-6">
      <Stepper steps={project.pipeline} current="cluster" projectId={project.id} />
      {locked ? (
        <EmptyState
          title="Classify the comments first"
          description="Repeated mistakes are found by grouping similar comments inside each category, so every comment needs a label first."
          action={
            <Link href={`/projects/${project.id}/classify`}>
              <Button size="sm">Go to Classify</Button>
            </Link>
          }
        />
      ) : status.loading && !s ? (
        <Loading />
      ) : status.error && !s ? (
        <ErrorState error={status.error} onRetry={status.refresh} title="Couldn't load this step" />
      ) : s ? (
        <>
          {(active || paused) && s.job && <Progress job={s.job} onChanged={changed} />}
          {step.status === "failed" && <Notice tone="danger">{step.detail ?? "Grouping failed."} Embeddings already made are kept, so running it again is cheap.</Notice>}
          {s.state.stale && s.job?.status === "done" && <Notice tone="warning">Some labels changed since the last grouping, so these groups may be out of date. Run it again to refresh them.</Notice>}
          <HowItWorks />
          <RunCard projectId={project.id} s={s} busy={active || paused} onStarted={changed} />
          {list.data && list.data.clusters.length > 0 && <Results projectId={project.id} clusters={list.data.clusters} />}
          {list.data && list.data.clusters.length === 0 && s.job?.status === "done" && (
            <EmptyState title="No repeated mistakes at these settings" description="Try a lower similarity, a smaller minimum group size, or fewer required pull requests, then run it again." />
          )}
        </>
      ) : null}
    </div>
  );
}

function HowItWorks() {
  return (
    <details className="group rounded-2xl border border-border bg-background px-5 py-3 text-sm">
      <summary className="cursor-pointer font-medium">How this works</summary>
      <div className="mt-3 max-w-3xl space-y-3 text-muted-foreground">
        <p>
          A repeated mistake is the same feedback showing up in several pull requests. The wording differs each time, so instead of matching text, comments are grouped by <em>meaning</em>.
        </p>
        <ol className="list-decimal space-y-2 pl-5">
          <li>
            <span className="font-medium text-foreground">Summaries.</span> Every classified comment has a one-line summary written during classification. Summaries are cleaner than raw comments (no bot boilerplate or code).
          </li>
          <li>
            <span className="font-medium text-foreground">Embeddings.</span> An embedding model turns each summary into a list of numbers so that similar meanings get similar numbers, even with different words. These are saved, so
            re-running does not pay for them again.
          </li>
          <li>
            <span className="font-medium text-foreground">Grouping.</span> Inside each category, a comment joins a group if it is similar enough to the group&apos;s average (cosine similarity, after subtracting what all
            comments have in common; without that step short summaries all look alike and whole categories merge into one blob). Comments in different categories are never mixed.
          </li>
          <li>
            <span className="font-medium text-foreground">Repeated, not one-off.</span> A group only counts if it has at least the minimum number of comments from at least the minimum number of different pull
            requests. Twelve comments on one PR is one incident, not a habit.
          </li>
          <li>
            <span className="font-medium text-foreground">Naming.</span> The strong model reads a sample of each group and writes the title and the &quot;what to do instead&quot; description.
          </li>
        </ol>
        <p>
          <span className="font-medium text-foreground">Tuning.</span> Raise <em>Similarity needed</em> for tighter groups that cover fewer comments; lower it to cover more, with looser groups. Comments that join no group
          were one-off feedback. Treat a group as &quot;reviewers said something like this N times&quot;, and skim its examples to confirm it is really one mistake. Groups made of the same bot comment posted on several lines
          count each post.
        </p>
      </div>
    </details>
  );
}

function Progress({ job, onChanged }: { job: JobView; onChanged: () => Promise<void> }) {
  const live = useJob(job.id);
  const j = live.job ?? job;
  const phase = ((j.details ?? {}) as { phase?: string }).phase;

  async function resume() {
    try {
      await api(`/api/jobs/${j.id}/control`, { method: "POST", json: { action: "resume" } });
      await onChanged();
    } catch (e) {
      toast.error((e as ClientApiError).message);
    }
  }

  return (
    <Card className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{j.status === "paused" ? "Paused" : phase === "naming" ? "Naming the groups..." : "Embedding comments..."}</h2>
        {j.status === "paused" && (
          <Button variant="outline" size="sm" onClick={resume}>
            Resume
          </Button>
        )}
      </div>
      <ProgressBar percent={j.percent} />
      <p className="text-xs text-muted-foreground">
        {j.progressCurrent} of {j.progressTotal} {phase === "naming" ? "groups" : "comments"}
      </p>
    </Card>
  );
}

function RunCard({ projectId, s, busy, onStarted }: { projectId: number; s: ClusterStatus; busy: boolean; onStarted: () => Promise<void> }) {
  const [threshold, setThreshold] = useState(String(s.params.threshold));
  const [minSize, setMinSize] = useState(String(s.params.minSize));
  const [minPrs, setMinPrs] = useState(String(s.params.minPrs));
  const [starting, setStarting] = useState(false);

  const t = Number(threshold);
  const size = Number(minSize);
  const prs = Number(minPrs);
  const valid = t >= 0.2 && t <= 0.95 && Number.isInteger(size) && size >= 2 && Number.isInteger(prs) && prs >= 1;
  const qs = `threshold=${t}&minSize=${size}&minPrs=${prs}`;
  const est = useApi<ClusterEstimate>(!busy && valid ? `/api/projects/${projectId}/cluster/estimate?${qs}` : null);

  async function start() {
    setStarting(true);
    try {
      await api(`/api/projects/${projectId}/cluster/run`, { method: "POST", json: { confirm: true, threshold: t, minSize: size, minPrs: prs } });
      await onStarted();
    } catch (e) {
      toast.error((e as ClientApiError).message);
    } finally {
      setStarting(false);
    }
  }

  const done = s.job?.status === "done";
  return (
    <Card className="space-y-4">
      <div className="max-w-2xl">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <Layers className="size-5" /> Find repeated mistakes
        </h2>
        <p className="text-sm text-muted-foreground">
          Within each category, comments whose summaries mean about the same thing are grouped. A group only counts as a repeated mistake if it has enough comments from enough different pull requests. Each group
          is then named by the strong model. Running it again replaces the groups; the embeddings are cached.
        </p>
      </div>
      {busy ? (
        <p className="text-sm text-muted-foreground">A run is in progress.</p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Similarity needed (0.2-0.95)" htmlFor="th" hint="Higher gives tighter groups that cover fewer comments.">
              <Input id="th" inputMode="decimal" value={threshold} onChange={(e) => setThreshold(e.target.value)} aria-invalid={!(t >= 0.2 && t <= 0.95)} />
            </Field>
            <Field label="Minimum comments per group" htmlFor="ms">
              <Input id="ms" inputMode="numeric" value={minSize} onChange={(e) => setMinSize(e.target.value)} aria-invalid={!(Number.isInteger(size) && size >= 2)} />
            </Field>
            <Field label="Minimum different pull requests" htmlFor="mp">
              <Input id="mp" inputMode="numeric" value={minPrs} onChange={(e) => setMinPrs(e.target.value)} aria-invalid={!(Number.isInteger(prs) && prs >= 1)} />
            </Field>
          </div>
          {!valid ? (
            <Notice tone="warning">Similarity must be between 0.2 and 0.95, the group size at least 2, and the pull request count at least 1.</Notice>
          ) : est.loading && !est.data ? (
            <p className="text-sm text-muted-foreground">Estimating the cost...</p>
          ) : est.error && !est.data ? (
            <Notice tone="warning">
              {est.error.message}{" "}
              {est.error.code === "not_configured" && (
                <Link href="/settings" className="font-medium underline">
                  Open Settings
                </Link>
              )}
            </Notice>
          ) : est.data ? (
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="rounded-xl bg-muted px-4 py-3">
                  <div className="text-sm text-muted-foreground">Comments</div>
                  <div className="text-2xl font-semibold">{est.data.eligible.toLocaleString()}</div>
                  <div className="text-xs text-muted-foreground">{est.data.toEmbed ? `${est.data.toEmbed.toLocaleString()} still to embed` : "all embeddings cached"}</div>
                </div>
                <div className="rounded-xl bg-muted px-4 py-3">
                  <div className="text-sm text-muted-foreground">Estimated cost</div>
                  <div className="text-2xl font-semibold">~{money(est.data.costUsd)}</div>
                  <div className="text-xs text-muted-foreground">
                    {est.data.clustersExact ? "" : "about "}
                    {est.data.clusters} groups to name with {est.data.namingModel}
                  </div>
                </div>
                <div className="rounded-xl bg-muted px-4 py-3">
                  <div className="text-sm text-muted-foreground">Budget</div>
                  <div className="text-2xl font-semibold">{money(Math.max(0, est.data.budget.capUsd - est.data.budget.spentUsd))}</div>
                  <div className="text-xs text-muted-foreground">
                    left of {money(est.data.budget.capUsd)} ({money(est.data.budget.spentUsd)} spent)
                  </div>
                </div>
              </div>
              {!est.data.budget.withinBudget && (
                <Notice tone="danger">
                  This would exceed the budget cap.{" "}
                  <Link href="/settings" className="underline">
                    Raise the cap in Settings
                  </Link>
                  .
                </Notice>
              )}
              <p className="text-xs text-muted-foreground">One-line summaries (secrets and emails removed) are sent to Gemini on Vertex AI. The estimate is approximate.</p>
              <Button onClick={start} disabled={starting || !est.data.budget.withinBudget}>
                <Play className="size-4" /> {starting ? "Starting..." : `Confirm and ${done ? "regroup" : "group"} (~${money(est.data.costUsd)})`}
              </Button>
            </>
          ) : null}
        </>
      )}
    </Card>
  );
}

function Results({ projectId, clusters }: { projectId: number; clusters: ClusterSummary[] }) {
  const [category, setCategory] = useState("");
  const categories = [...new Set(clusters.map((c) => c.category))].sort();
  const shown = clusters.filter((c) => !category || c.category === category);
  const covered = shown.reduce((n, c) => n + c.comments, 0);
  const [open, setOpen] = useState<number | null>(null);

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-3">
        <Stat label="Repeated mistakes" value={shown.length.toLocaleString()} />
        <Stat label="Comments in them" value={covered.toLocaleString()} />
        <Stat label="Largest group" value={shown[0] ? `${shown[0].comments} comments` : "-"} />
      </div>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Repeated mistakes</h2>
        <Select aria-label="Category" className="w-auto max-w-64" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">All categories</option>
          {categories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </Select>
      </div>
      <ul className="space-y-3">
        {shown.map((c) => (
          <li key={c.id}>
            <ClusterCard projectId={projectId} c={c} open={open === c.id} onToggle={() => setOpen(open === c.id ? null : c.id)} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function ClusterCard({ projectId, c, open, onToggle }: { projectId: number; c: ClusterSummary; open: boolean; onToggle: () => void }) {
  return (
    <Card className="space-y-3">
      <button className="flex w-full items-start justify-between gap-3 text-left" onClick={onToggle} aria-expanded={open}>
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-semibold">{c.title}</h3>
            <Badge>{c.category}</Badge>
          </div>
          {c.description && <p className="text-sm text-muted-foreground">{c.description}</p>}
          {c.topAreas.length > 0 && <p className="text-xs text-muted-foreground">Mostly in {c.topAreas.map((a) => `${a.area} (${a.count})`).join(", ")}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-3 text-sm">
          <span className="text-right">
            <span className="block font-semibold">{c.comments} comments</span>
            <span className="text-muted-foreground">
              {c.prs} PRs · {c.aiComments} AI / {c.humanComments} human
            </span>
          </span>
          {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
        </div>
      </button>
      {open && <ClusterDetailView projectId={projectId} id={c.id} count={c.comments} />}
    </Card>
  );
}

function ClusterDetailView({ projectId, id, count }: { projectId: number; id: number; count: number }) {
  const [authors, setAuthors] = useState(false);
  const { data, error, loading, refresh } = useApi<ClusterDetail>(`/api/projects/${projectId}/clusters/${id}?authors=${authors}`);
  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorState error={error} onRetry={refresh} title="Couldn't load this group" />;
  if (!data) return null;
  const max = Math.max(...data.byArea.map((a) => a.count), 1);

  return (
    <div className="space-y-4 border-t border-border pt-4">
      {data.representative && (
        <div className="rounded-lg bg-muted/50 px-3 py-2 text-sm">
          <div className="mb-1 text-xs font-medium text-muted-foreground">Most typical comment</div>
          {data.representative.snippet}
        </div>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <h4 className="mb-2 text-sm font-semibold">Where it happens</h4>
          <ul className="space-y-1.5 text-sm">
            {data.byArea.slice(0, 8).map((a) => (
              <li key={a.area} className="flex items-center gap-2">
                <span className="w-44 truncate font-mono text-xs" title={a.area}>
                  {a.area}
                </span>
                <span className="h-2 flex-1 rounded-full bg-muted">
                  <span className="block h-2 rounded-full bg-accent" style={{ width: `${(a.count / max) * 100}%` }} />
                </span>
                <span className="w-6 text-right text-muted-foreground">{a.count}</span>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h4 className="mb-2 text-sm font-semibold">Pull requests</h4>
          <ul className="flex flex-wrap gap-1.5">
            {data.prList.slice(0, 20).map((p) => (
              <li key={p.number}>
                <a href={p.url} target="_blank" rel="noreferrer" title={p.title ?? ""} className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-0.5 text-xs hover:bg-border">
                  #{p.number}
                  {p.count > 1 ? ` ×${p.count}` : ""}
                </a>
              </li>
            ))}
            {data.prList.length > 20 && <li className="px-1 text-xs text-muted-foreground">+{data.prList.length - 20} more</li>}
          </ul>
        </div>
      </div>

      <div>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-semibold">Examples</h4>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input type="checkbox" className="size-4 accent-black" checked={authors} onChange={(e) => setAuthors(e.target.checked)} />
            Show who wrote them
          </label>
        </div>
        <ul className="space-y-2">
          {data.examples.slice(0, 6).map((e) => (
            <li key={e.id} className="rounded-lg border border-border px-3 py-2 text-sm">
              <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span>PR #{e.prNumber}</span>
                {e.isBot && <Badge tone="info">AI</Badge>}
                {authors && e.author && <span className="font-medium text-foreground">{e.author}</span>}
                {e.path && <span className="max-w-64 truncate font-mono">{e.path}</span>}
                <a href={e.url} target="_blank" rel="noreferrer" aria-label="Open on GitHub" className="ml-auto hover:text-foreground">
                  <ExternalLink className="size-3.5" />
                </a>
              </div>
              {e.snippet}
            </li>
          ))}
        </ul>
        {authors && data.byAuthor && (
          <p className="mt-2 text-xs text-muted-foreground">
            Who: {data.byAuthor.slice(0, 6).map((a) => `${a.author}${a.isBot ? " (AI)" : ""} ${a.count}`).join(", ")}
          </p>
        )}
        <Link href={`/projects/${projectId}/explorer?cluster=${id}`} className={cn("mt-3 inline-block text-sm font-medium text-accent hover:underline")}>
          Open all {count} comments in the Explorer
        </Link>
      </div>
    </div>
  );
}
