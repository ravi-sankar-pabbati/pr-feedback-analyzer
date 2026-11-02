"use client";

import { Bot, GitMerge, Lock, LockOpen, Plus, RotateCcw, Scissors, Sparkles, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { useProject } from "@/components/project-context";
import { EmptyState, ErrorState, Loading } from "@/components/state-views";
import { Stepper } from "@/components/stepper";
import { Button } from "@/components/ui/button";
import { Badge, Card, Notice, ProgressBar } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/form";
import { api, useApi, type ClientApiError } from "@/lib/api";
import { useJob } from "@/lib/use-job";
import { cn } from "@/lib/utils";
import type { BudgetStatus } from "@/server/llm/usage";
import type { CategorySample, CategoryView, TaxonomyEstimate } from "@/server/taxonomy/service";
import type { JobView } from "@/server/jobs/view";

interface TaxonomyData {
  categories: CategoryView[];
  locked: boolean;
  sampleSize: number;
  job: JobView | null;
  budget: BudgetStatus;
}
interface Samples {
  samples: CategorySample[];
  total: number;
  page: number;
  pageSize: number;
}

const money = (n: number) => `$${n < 0.01 ? n.toFixed(4) : n.toFixed(2)}`;
const tokens = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

/** Diff snippet with + / - lines tinted like the mockup. */
function Code({ snippet }: { snippet: string }) {
  return (
    <pre className="overflow-x-auto rounded-lg border border-border bg-muted/60 text-xs leading-5">
      {snippet.split("\n").map((line, i) => (
        <div key={i} className={cn("px-3 font-mono whitespace-pre", line.startsWith("+") && "bg-green-100 text-green-900", line.startsWith("-") && "bg-danger-bg text-danger")}>
          {line || " "}
        </div>
      ))}
    </pre>
  );
}

export default function TaxonomyPage() {
  const { project, refresh: refreshProject } = useProject();
  const step = project.pipeline.find((s) => s.key === "taxonomy")!;
  const locked = step.status === "locked";
  const jobActive = step.status === "running" || step.status === "paused";

  const data = useApi<TaxonomyData>(locked ? null : `/api/projects/${project.id}/taxonomy`, { pollMs: jobActive ? 2500 : undefined });
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const t = data.data;
  const selected = t?.categories.find((c) => c.id === selectedId) ?? t?.categories[0] ?? null;

  async function changed() {
    await Promise.all([data.refresh(), refreshProject()]);
  }

  return (
    <div className="space-y-6">
      <Stepper steps={project.pipeline} current="taxonomy" projectId={project.id} />

      {locked ? (
        <EmptyState
          title="Filter the comments first"
          description="Categories are proposed from the comments that survive the filter step."
          action={
            <Link href={`/projects/${project.id}/filter`}>
              <Button size="sm">Go to Filter</Button>
            </Link>
          }
        />
      ) : data.loading && !t ? (
        <Loading />
      ) : data.error && !t ? (
        <ErrorState error={data.error} onRetry={data.refresh} title="Couldn't load the taxonomy" />
      ) : t ? (
        <>
          {jobActive && t.job && <DiscoveryProgress job={t.job} />}
          {step.status === "failed" && <Notice tone="danger">{step.detail ?? "Category discovery failed."} You can try again.</Notice>}

          {t.categories.length === 0 ? (
            !jobActive && <Discover projectId={project.id} onStarted={changed} />
          ) : (
            <Editor
              projectId={project.id}
              t={t}
              selected={selected}
              onSelect={setSelectedId}
              busy={jobActive}
              onChanged={changed}
            />
          )}
        </>
      ) : null}
    </div>
  );
}

// -------------------------------------------------------------------- discovery

function EstimateBox({ projectId, children }: { projectId: number; children: (e: TaxonomyEstimate) => React.ReactNode }) {
  const est = useApi<TaxonomyEstimate>(`/api/projects/${projectId}/taxonomy/estimate`);
  if (est.loading && !est.data) return <p className="text-sm text-muted-foreground">Estimating the cost...</p>;
  if (est.error && !est.data) {
    const notConfigured = est.error.code === "not_configured";
    return (
      <Notice tone="warning">
        {est.error.message}{" "}
        {notConfigured && (
          <Link href="/settings" className="font-medium underline">
            Open Settings
          </Link>
        )}
      </Notice>
    );
  }
  return est.data ? <>{children(est.data)}</> : null;
}

function CostSummary({ e }: { e: TaxonomyEstimate }) {
  return (
    <div className="space-y-2">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl bg-muted px-4 py-3">
          <div className="text-sm text-muted-foreground">Comments sampled</div>
          <div className="text-2xl font-semibold">{e.sampleSize}</div>
          <div className="text-xs text-muted-foreground">of {e.eligibleComments.toLocaleString()} kept after filtering</div>
        </div>
        <div className="rounded-xl bg-muted px-4 py-3">
          <div className="text-sm text-muted-foreground">Estimated cost</div>
          <div className="text-2xl font-semibold">~{money(e.costUsd)}</div>
          <div className="text-xs text-muted-foreground">
            one {e.model} call, ~{tokens(e.inputTokens)} in / ~{tokens(e.outputTokens)} out
          </div>
        </div>
        <div className="rounded-xl bg-muted px-4 py-3">
          <div className="text-sm text-muted-foreground">Budget</div>
          <div className="text-2xl font-semibold">{money(Math.max(0, e.budget.capUsd - e.budget.spentUsd))}</div>
          <div className="text-xs text-muted-foreground">
            left of {money(e.budget.capUsd)} ({money(e.budget.spentUsd)} spent)
          </div>
        </div>
      </div>
      {!e.budget.withinBudget && <Notice tone="danger">This would exceed the budget cap. Raise it in Settings to continue.</Notice>}
      <p className="text-xs text-muted-foreground">
        Takes about 2 to 4 minutes. The sampled comments (secrets and emails removed) are sent to Gemini on Vertex AI. The estimate is approximate because the model&apos;s thinking length varies.
      </p>
    </div>
  );
}

async function startDiscovery(projectId: number): Promise<boolean> {
  try {
    await api(`/api/projects/${projectId}/taxonomy/discover`, { method: "POST", json: { confirm: true } });
    return true;
  } catch (e) {
    toast.error((e as ClientApiError).message);
    return false;
  }
}

function Discover({ projectId, onStarted }: { projectId: number; onStarted: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <Card className="space-y-4">
      <div className="max-w-2xl">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <Sparkles className="size-5" /> Discover feedback categories
        </h2>
        <p className="text-sm text-muted-foreground">
          An LLM reads a sample of the real review comments and proposes 8 to 12 categories. You then rename, merge, split or add categories and lock the result before comments are classified.
        </p>
      </div>
      <EstimateBox projectId={projectId}>
        {(e) => (
          <>
            <CostSummary e={e} />
            <Button
              disabled={busy || !e.budget.withinBudget}
              onClick={async () => {
                setBusy(true);
                if (await startDiscovery(projectId)) await onStarted();
                setBusy(false);
              }}
            >
              <Sparkles className="size-4" /> {busy ? "Starting..." : `Confirm and discover (~${money(e.costUsd)})`}
            </Button>
          </>
        )}
      </EstimateBox>
    </Card>
  );
}

function DiscoveryProgress({ job }: { job: JobView }) {
  const live = useJob(job.id);
  const j = live.job ?? job;
  const last = live.logs.filter((l) => l.level !== "error").slice(-1)[0]?.message;
  return (
    <Card className="space-y-3">
      <h2 className="text-lg font-semibold">{j.status === "paused" ? "Paused" : "Working on it..."}</h2>
      <ProgressBar percent={j.percent} />
      <p className="text-sm text-muted-foreground">{last ?? "Starting..."}</p>
      <p className="text-xs text-muted-foreground">This usually takes 2 to 4 minutes. You can leave this page; the job keeps running.</p>
    </Card>
  );
}

// ---------------------------------------------------------------------- editor

function Editor({
  projectId,
  t,
  selected,
  onSelect,
  busy,
  onChanged,
}: {
  projectId: number;
  t: TaxonomyData;
  selected: CategoryView | null;
  onSelect: (id: number) => void;
  busy: boolean;
  onChanged: () => Promise<void>;
}) {
  const [addOpen, setAddOpen] = useState(false);
  const [rerunOpen, setRerunOpen] = useState(false);
  const real = t.categories.filter((c) => !c.isSystem);
  const unclear = t.categories.find((c) => c.isSystem);
  const readOnly = t.locked || busy;

  async function lock(locked: boolean) {
    try {
      await api(`/api/projects/${projectId}/taxonomy/lock`, { method: "POST", json: { locked } });
      toast.success(locked ? "Taxonomy locked. Classification can use it now." : "Taxonomy unlocked. Existing labels will be stale until you re-classify.");
      await onChanged();
    } catch (e) {
      toast.error((e as ClientApiError).message);
    }
  }

  return (
    <>
      {t.locked && (
        <Notice tone="success" className="flex items-center justify-between gap-3">
          <span className="flex items-center gap-2">
            <Lock className="size-4" /> The taxonomy is locked, so counts stay comparable across runs.
          </span>
          <Button variant="outline" size="sm" onClick={() => lock(false)}>
            <LockOpen className="size-4" /> Unlock to edit
          </Button>
        </Notice>
      )}

      <Card className="overflow-hidden p-0">
        <div className="grid min-h-[28rem] md:grid-cols-[18rem_1fr]">
          <aside className="min-w-0 border-b border-border p-3 md:border-b-0 md:border-r">
            <p className="px-2 py-2 text-xs text-muted-foreground">Proposed from {t.sampleSize} sampled comments</p>
            <ul className="space-y-1">
              {t.categories.map((c) => (
                <li key={c.id}>
                  <button
                    onClick={() => onSelect(c.id)}
                    className={cn(
                      "flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm hover:bg-muted",
                      selected?.id === c.id && "bg-accent-soft font-medium text-accent",
                      c.isSystem && selected?.id !== c.id && "text-warning-fg",
                    )}
                  >
                    <span className="truncate">{c.name}</span>
                    <span className="ml-2 tabular-nums text-muted-foreground">{c.count}</span>
                  </button>
                </li>
              ))}
            </ul>
            <Button variant="outline" className="mt-3 w-full" disabled={readOnly} onClick={() => setAddOpen(true)}>
              <Plus className="size-4" /> Add category
            </Button>
          </aside>

          <section className="min-w-0 p-5">{selected && <CategoryPane key={selected.id} projectId={projectId} cat={selected} all={t.categories} readOnly={readOnly} onChanged={onChanged} onSelect={onSelect} />}</section>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-4">
          <span className="text-sm text-muted-foreground">
            {real.length} categories, {unclear?.count ?? 0} unclear
          </span>
          <div className="flex gap-2">
            <Button variant="outline" disabled={t.locked || busy} onClick={() => setRerunOpen(true)}>
              <RotateCcw className="size-4" /> Re-run discovery
            </Button>
            {!t.locked && (
              <Button disabled={busy || real.length < 2} onClick={() => lock(true)} title={real.length < 2 ? "Create at least two categories first" : undefined}>
                <Lock className="size-4" /> Lock taxonomy
              </Button>
            )}
          </div>
        </div>
      </Card>

      <AddDialog open={addOpen} onOpenChange={setAddOpen} projectId={projectId} onDone={onChanged} />
      <Dialog open={rerunOpen} onOpenChange={setRerunOpen}>
        <DialogContent title="Re-run discovery?" description="This replaces the current proposals, including any edits you made, with a fresh set from a new model call.">
          {rerunOpen && (
            <EstimateBox projectId={projectId}>
              {(e) => (
                <div className="space-y-4">
                  <CostSummary e={e} />
                  <div className="flex justify-end gap-2">
                    <Button variant="outline" onClick={() => setRerunOpen(false)}>
                      Cancel
                    </Button>
                    <Button
                      disabled={!e.budget.withinBudget}
                      onClick={async () => {
                        if (await startDiscovery(projectId)) {
                          setRerunOpen(false);
                          await onChanged();
                        }
                      }}
                    >
                      Replace proposals (~{money(e.costUsd)})
                    </Button>
                  </div>
                </div>
              )}
            </EstimateBox>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function AddDialog({ open, onOpenChange, projectId, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; projectId: number; onDone: () => Promise<void> }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function add() {
    setError(null);
    try {
      await api(`/api/projects/${projectId}/taxonomy/categories`, { method: "POST", json: { name, description: description || null } });
      setName("");
      setDescription("");
      onOpenChange(false);
      await onDone();
    } catch (e) {
      setError((e as ClientApiError).message);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Add a category" description="Your own category is used when comments are classified, alongside the proposed ones.">
        <div className="space-y-3">
          <Field label="Name" htmlFor="new-cat-name">
            <Input id="new-cat-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Accessibility" />
          </Field>
          <Field label="Description" htmlFor="new-cat-desc" hint="One sentence on what belongs here; the classifier reads it.">
            <Input id="new-cat-desc" value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          {error && (
            <p className="text-sm text-danger" role="alert">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button disabled={name.trim().length < 2} onClick={add}>
              Add category
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function CategoryPane({
  projectId,
  cat,
  all,
  readOnly,
  onChanged,
  onSelect,
}: {
  projectId: number;
  cat: CategoryView;
  all: CategoryView[];
  readOnly: boolean;
  onChanged: () => Promise<void>;
  onSelect: (id: number) => void;
}) {
  const [name, setName] = useState(cat.name);
  const [description, setDescription] = useState(cat.description ?? "");
  const [mergeOpen, setMergeOpen] = useState(false);
  const [target, setTarget] = useState<number | "">("");
  const [splitOpen, setSplitOpen] = useState(false);
  const [page, setPage] = useState(1);
  const samples = useApi<Samples>(`/api/projects/${projectId}/taxonomy/categories/${cat.id}/samples?page=${page}&pageSize=5`);
  const dirty = name !== cat.name || description !== (cat.description ?? "");

  const base = `/api/projects/${projectId}/taxonomy/categories/${cat.id}`;
  async function run(fn: () => Promise<unknown>, ok?: string) {
    try {
      await fn();
      if (ok) toast.success(ok);
      await onChanged();
      return true;
    } catch (e) {
      toast.error((e as ClientApiError).message);
      return false;
    }
  }

  const others = all.filter((c) => c.id !== cat.id);

  return (
    <div className="space-y-5">
      <Field label="Category name" htmlFor="cat-name">
        <Input id="cat-name" value={name} onChange={(e) => setName(e.target.value)} disabled={readOnly || cat.isSystem} />
      </Field>
      <Field label="Description" htmlFor="cat-desc">
        <Input id="cat-desc" value={description} onChange={(e) => setDescription(e.target.value)} disabled={readOnly} />
      </Field>

      <div className="flex flex-wrap gap-2">
        {dirty && (
          <Button disabled={readOnly || name.trim().length < 2} onClick={() => run(() => api(base, { method: "PATCH", json: { name, description: description || null } }), "Saved")}>
            Save changes
          </Button>
        )}
        <Button variant="outline" disabled={readOnly || cat.isSystem} onClick={() => setMergeOpen(true)}>
          <GitMerge className="size-4" /> Merge into
        </Button>
        <Button variant="outline" disabled={readOnly || cat.isSystem || cat.count < 6} onClick={() => setSplitOpen(true)} title={cat.count < 6 ? "Needs at least 6 example comments" : undefined}>
          <Scissors className="size-4" /> Split
        </Button>
        <Button
          variant="danger"
          disabled={readOnly || cat.isSystem}
          onClick={async () => {
            if (!confirm(`Delete "${cat.name}"? Its ${cat.count} examples move to Unclear.`)) return;
            if (await run(() => api(base, { method: "DELETE" }), "Category deleted")) onSelect(all.find((c) => c.id !== cat.id)?.id ?? 0);
          }}
        >
          <Trash2 className="size-4" /> Delete
        </Button>
      </div>
      {cat.isSystem && <p className="text-xs text-muted-foreground">Unclear is reserved: it collects comments that are ambiguous or lack context, and can&apos;t be renamed, merged away or deleted.</p>}

      <div>
        <h3 className="mb-2 font-medium">Sample comments ({cat.count})</h3>
        {samples.loading && !samples.data ? (
          <Loading />
        ) : samples.error && !samples.data ? (
          <ErrorState error={samples.error} onRetry={samples.refresh} />
        ) : samples.data && samples.data.samples.length === 0 ? (
          <p className="text-sm text-muted-foreground">No example comments yet. Examples are assigned when discovery runs.</p>
        ) : (
          <ul className="space-y-3">
            {samples.data?.samples.map((s) => (
              <li key={s.id} className="min-w-0 space-y-2 rounded-xl border border-border p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
                  <span className="flex flex-wrap items-center gap-1.5">
                    {s.isBot && <Bot className="size-3.5" />}
                    <span className="font-medium text-foreground">{s.author ?? "unknown"}</span> on PR #{s.prNumber}
                    {s.path && <> · {s.path}</>}
                  </span>
                  {s.confidence !== null && <Badge>confidence {s.confidence.toFixed(2)}</Badge>}
                </div>
                <p className="whitespace-pre-wrap break-words text-sm">{s.body}</p>
                {s.codeSnippet && <Code snippet={s.codeSnippet} />}
              </li>
            ))}
          </ul>
        )}
        {samples.data && samples.data.total > samples.data.pageSize && (
          <div className="mt-3 flex items-center justify-between text-sm text-muted-foreground">
            <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
              Previous
            </Button>
            <span>
              {(page - 1) * samples.data.pageSize + 1}-{Math.min(page * samples.data.pageSize, samples.data.total)} of {samples.data.total}
            </span>
            <Button variant="outline" size="sm" disabled={page * samples.data.pageSize >= samples.data.total} onClick={() => setPage(page + 1)}>
              Next
            </Button>
          </div>
        )}
      </div>

      <Dialog open={mergeOpen} onOpenChange={setMergeOpen}>
        <DialogContent title={`Merge "${cat.name}" into...`} description="Its example comments move to the category you pick, and this category is removed.">
          <div className="space-y-4">
            <Select aria-label="Merge target" value={target} onChange={(e) => setTarget(e.target.value ? Number(e.target.value) : "")}>
              <option value="">Choose a category</option>
              {others.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.count})
                </option>
              ))}
            </Select>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setMergeOpen(false)}>
                Cancel
              </Button>
              <Button
                disabled={target === ""}
                onClick={async () => {
                  if (target !== "" && (await run(() => api(`${base}/merge`, { method: "POST", json: { targetId: target } }), "Categories merged"))) {
                    setMergeOpen(false);
                    onSelect(target);
                  }
                }}
              >
                Merge
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={splitOpen} onOpenChange={setSplitOpen}>
        <DialogContent title={`Split "${cat.name}"?`} description="The model re-reads this category's example comments and proposes 2 to 4 narrower categories to replace it. It takes about a minute and costs a few cents.">
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setSplitOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={async () => {
                if (await run(() => api(`${base}/split`, { method: "POST" }), "Splitting... this takes about a minute.")) setSplitOpen(false);
              }}
            >
              Split with the model
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
