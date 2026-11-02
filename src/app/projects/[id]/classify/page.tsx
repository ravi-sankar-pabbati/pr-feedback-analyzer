"use client";

import { Download, Play, Tags } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { HumanBotBars } from "@/components/charts";
import { useProject } from "@/components/project-context";
import { EmptyState, ErrorState, Loading } from "@/components/state-views";
import { Stepper } from "@/components/stepper";
import { Button } from "@/components/ui/button";
import { Card, Notice, ProgressBar, Stat } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/form";
import { api, useApi, type ClientApiError } from "@/lib/api";
import { useJob } from "@/lib/use-job";
import type { ClassifyEstimate, ClassifyStatus } from "@/server/classify/service";
import type { JobView } from "@/server/jobs/view";
import type { BudgetStatus } from "@/server/llm/usage";

interface ClassifyData {
  status: ClassifyStatus;
  taxonomyHash: string | null;
  job: JobView | null;
  budget: BudgetStatus;
}

const money = (n: number) => `$${n < 0.01 ? n.toFixed(4) : n.toFixed(2)}`;
const tokens = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

export default function ClassifyPage() {
  const { project, refresh: refreshProject } = useProject();
  const step = project.pipeline.find((s) => s.key === "classify")!;
  const locked = step.status === "locked";
  const active = step.status === "running";
  const paused = step.status === "paused";

  const data = useApi<ClassifyData>(locked ? null : `/api/projects/${project.id}/classify`, { pollMs: active ? 2500 : undefined });
  const d = data.data;

  async function changed() {
    await Promise.all([data.refresh(), refreshProject()]);
  }

  return (
    <div className="space-y-6">
      <Stepper steps={project.pipeline} current="classify" projectId={project.id} />

      {locked ? (
        <EmptyState
          title="Lock the taxonomy first"
          description="Comments are classified against a locked set of categories, so counts stay comparable across runs."
          action={
            <Link href={`/projects/${project.id}/taxonomy`}>
              <Button size="sm">Go to Taxonomy</Button>
            </Link>
          }
        />
      ) : data.loading && !d ? (
        <Loading />
      ) : data.error && !d ? (
        <ErrorState error={data.error} onRetry={data.refresh} title="Couldn't load classification status" />
      ) : d ? (
        <>
          {(active || paused) && d.job && <Progress job={d.job} onChanged={changed} />}
          {step.status === "failed" && <Notice tone="danger">{step.detail ?? "Classification failed."} Progress is saved; run it again to continue.</Notice>}
          <Overview projectId={project.id} d={d} busy={active || paused} onStarted={changed} />
          {d.status.current > 0 && <Results projectId={project.id} d={d} />}
        </>
      ) : null}
    </div>
  );
}

function Progress({ job, onChanged }: { job: JobView; onChanged: () => Promise<void> }) {
  const live = useJob(job.id);
  const j = live.job ?? job;
  const details = (j.details ?? {}) as { phase?: string; classified?: number; remaining?: number; costUsd?: number };
  const budget = j.status === "paused" && details.phase === "budget";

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
        <h2 className="text-lg font-semibold">{budget ? "Stopped at the budget cap" : j.status === "paused" ? "Paused" : "Classifying comments..."}</h2>
        {j.status === "paused" && (
          <Button variant="outline" size="sm" onClick={resume}>
            Resume
          </Button>
        )}
      </div>
      <ProgressBar percent={j.percent} tone={budget ? "warning" : "accent"} />
      <p className="text-xs text-muted-foreground">
        {j.progressCurrent} of {j.progressTotal} comments{j.failedItems ? ` · ${j.failedItems} skipped` : ""}
        {j.status === "running" && j.etaSeconds != null ? ` · about ${Math.max(1, Math.round(j.etaSeconds / 60))} min left` : ""}
      </p>
      {budget && (
        <Notice tone="warning">
          The next batch would have gone over this project&apos;s LLM budget, so the run stopped with {details.remaining ?? "some"} comments still unlabelled. Labels already saved are kept.{" "}
          <Link href="/settings" className="font-medium underline">
            Raise the cap in Settings
          </Link>
          , then press Resume.
        </Notice>
      )}
    </Card>
  );
}

function Overview({ projectId, d, busy, onStarted }: { projectId: number; d: ClassifyData; busy: boolean; onStarted: () => Promise<void> }) {
  const s = d.status;
  const needs = s.unlabelled + s.stale;
  const [limit, setLimit] = useState("");
  const max = limit.trim() && Number.isInteger(Number(limit)) && Number(limit) > 0 ? Number(limit) : null;
  const invalidLimit = limit.trim() !== "" && max === null;
  const est = useApi<ClassifyEstimate>(needs > 0 && !busy && !invalidLimit ? `/api/projects/${projectId}/classify/estimate${max ? `?maxComments=${max}` : ""}` : null);
  const [starting, setStarting] = useState(false);

  async function start() {
    setStarting(true);
    try {
      await api(`/api/projects/${projectId}/classify/run`, { method: "POST", json: { confirm: true, maxComments: max } });
      await onStarted();
    } catch (e) {
      toast.error((e as ClientApiError).message);
    } finally {
      setStarting(false);
    }
  }

  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Comments to label" value={s.eligible.toLocaleString()} />
        <Stat label="Labelled" value={s.current.toLocaleString()} />
        <Stat label={s.stale > 0 ? "Stale or unlabelled" : "Still unlabelled"} value={needs.toLocaleString()} />
        <Stat label="Low confidence" value={s.lowConfidence.toLocaleString()} />
      </div>
      {s.stale > 0 && (
        <Notice tone="warning">
          {s.stale.toLocaleString()} labels were made with a different taxonomy, model or prompt and will be redone on the next run.
        </Notice>
      )}

      <Card className="space-y-4">
        <div className="max-w-2xl">
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <Tags className="size-5" /> Classify comments
          </h2>
          <p className="text-sm text-muted-foreground">
            Each kept comment gets a category from the locked taxonomy, a severity, an actionable flag, a one-line summary and a confidence. Answers below {Math.round(0.5 * 100)}% confidence are filed under
            Unclear for you to spot-check. Finished labels are cached, so re-running only does new or changed comments.
          </p>
        </div>

        {needs === 0 ? (
          <Notice tone="success">Every kept comment is labelled with the current taxonomy. Nothing to do.</Notice>
        ) : busy ? (
          <p className="text-sm text-muted-foreground">A run is in progress.</p>
        ) : (
          <>
            <Field label="Limit to the first N comments (optional)" htmlFor="limit" hint={invalidLimit ? <span className="text-danger">Enter a whole number greater than 0.</span> : "Handy for a cheap trial run before labelling everything."}>
              <Input id="limit" className="max-w-40" inputMode="numeric" value={limit} onChange={(e) => setLimit(e.target.value)} aria-invalid={invalidLimit} />
            </Field>
            {est.loading && !est.data ? (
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
                    <div className="text-2xl font-semibold">{est.data.toClassify.toLocaleString()}</div>
                    <div className="text-xs text-muted-foreground">
                      in {est.data.batches} calls{est.data.alreadyDone ? `, ${est.data.alreadyDone.toLocaleString()} already done` : ""}
                      {est.data.leftOut ? `, ${est.data.leftOut.toLocaleString()} left for later` : ""}
                    </div>
                  </div>
                  <div className="rounded-xl bg-muted px-4 py-3">
                    <div className="text-sm text-muted-foreground">Estimated cost</div>
                    <div className="text-2xl font-semibold">~{money(est.data.costUsd)}</div>
                    <div className="text-xs text-muted-foreground">
                      {est.data.model}, ~{tokens(est.data.inputTokens)} in / ~{tokens(est.data.outputTokens)} out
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
                    This would exceed the budget cap. Limit the number of comments above, or raise the cap in{" "}
                    <Link href="/settings" className="underline">
                      Settings
                    </Link>
                    . A run also stops by itself if it reaches the cap.
                  </Notice>
                )}
                <p className="text-xs text-muted-foreground">Comment text, code and PR titles (secrets and emails removed) are sent to Gemini on Vertex AI. The estimate is approximate.</p>
                <Button onClick={start} disabled={starting || !est.data.budget.withinBudget}>
                  <Play className="size-4" /> {starting ? "Starting..." : `Confirm and classify (~${money(est.data.costUsd)})`}
                </Button>
              </>
            ) : null}
          </>
        )}
      </Card>
    </>
  );
}

function Results({ projectId, d }: { projectId: number; d: ClassifyData }) {
  const rows = d.status.categories.map((c) => ({ label: c.category, human: c.human, bot: c.bot }));
  return (
    <>
      <Card>
        <div className="mb-2 flex items-center justify-between gap-3">
          <h3 className="font-semibold">Feedback by category</h3>
          <Link href={`/projects/${projectId}/dashboard`} className="text-sm font-medium text-accent hover:underline">
            Open the dashboard
          </Link>
        </div>
        {rows.length ? <HumanBotBars data={rows} labelWidth={200} /> : <p className="text-sm text-muted-foreground">No labelled comments yet.</p>}
      </Card>

      <Card className="space-y-3">
        <div>
          <h3 className="font-semibold">Spot-check the labels</h3>
          <p className="text-sm text-muted-foreground">
            Download a CSV, fill in the blank <code>your_category</code> column for what you think each label should be, and compare. The random sample estimates overall accuracy; the least-confident list shows where the
            model is unsure.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a href={`/api/projects/${projectId}/classify/export?count=100&mode=random`}>
            <Button variant="outline" size="sm">
              <Download className="size-4" /> 100 random labels (CSV)
            </Button>
          </a>
          <a href={`/api/projects/${projectId}/classify/export?count=100&mode=low-confidence`}>
            <Button variant="outline" size="sm">
              <Download className="size-4" /> 100 least confident (CSV)
            </Button>
          </a>
        </div>
      </Card>
    </>
  );
}
