"use client";

import { ChevronDown, ChevronRight, Download, FileText, Play } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { useProject } from "@/components/project-context";
import { EmptyState, ErrorState, Loading } from "@/components/state-views";
import { Stepper } from "@/components/stepper";
import { Button } from "@/components/ui/button";
import { Badge, Card, Notice, ProgressBar } from "@/components/ui/card";
import { api, useApi, type ClientApiError } from "@/lib/api";
import { useJob } from "@/lib/use-job";
import { formatDateTime } from "@/lib/utils";
import type { ArtifactRecord, GenerationEstimate } from "@/server/artifacts/service";
import type { JobView } from "@/server/jobs/view";
import type { BudgetStatus } from "@/server/llm/usage";

type FileInfo = Omit<ArtifactRecord, "content"> & { chars: number };
interface GenerateStatus {
  job: JobView | null;
  files: FileInfo[];
  budget: BudgetStatus;
}

const money = (n: number) => `$${n < 0.01 ? n.toFixed(4) : n.toFixed(2)}`;
const label = (f: Pick<FileInfo, "kind" | "slug">) => (f.kind === "skill" ? `${f.slug}/SKILL.md` : f.kind === "checklist" ? "CHECKLIST.md" : "REPORT.md");

export default function GeneratePage() {
  const { project, refresh: refreshProject } = useProject();
  const step = project.pipeline.find((s) => s.key === "generate")!;
  const locked = step.status === "locked";
  const active = step.status === "running";
  const paused = step.status === "paused";

  const status = useApi<GenerateStatus>(locked ? null : `/api/projects/${project.id}/generate`, { pollMs: active ? 2500 : undefined });
  const s = status.data;

  async function changed() {
    await Promise.all([status.refresh(), refreshProject()]);
  }

  return (
    <div className="space-y-6">
      <Stepper steps={project.pipeline} current="generate" projectId={project.id} />
      {locked ? (
        <EmptyState
          title="Find the repeated mistakes first"
          description="Skill files and the checklist are written from the groups of repeated mistakes, so the Cluster step has to run first."
          action={
            <Link href={`/projects/${project.id}/cluster`}>
              <Button size="sm">Go to Cluster</Button>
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
          {step.status === "failed" && <Notice tone="danger">{step.detail ?? "Generation failed."} Files finished before the failure are kept; run it again to continue.</Notice>}
          <RunCard projectId={project.id} hasFiles={s.files.length > 0} busy={active || paused} onStarted={changed} />
          {s.files.length > 0 && <Files projectId={project.id} files={s.files} />}
        </>
      ) : null}
    </div>
  );
}

function Progress({ job, onChanged }: { job: JobView; onChanged: () => Promise<void> }) {
  const live = useJob(job.id);
  const j = live.job ?? job;
  const current = ((j.details ?? {}) as { current?: string }).current;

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
        <h2 className="text-lg font-semibold">{j.status === "paused" ? "Paused" : "Writing files..."}</h2>
        {j.status === "paused" && (
          <Button variant="outline" size="sm" onClick={resume}>
            Resume
          </Button>
        )}
      </div>
      <ProgressBar percent={j.percent} />
      <p className="text-xs text-muted-foreground">
        {j.progressCurrent} of {j.progressTotal} files{current ? ` · last finished: ${current}` : ""}
        {j.status === "running" && j.etaSeconds != null ? ` · about ${Math.max(1, Math.round(j.etaSeconds / 60))} min left` : ""}
      </p>
    </Card>
  );
}

function RunCard({ projectId, hasFiles, busy, onStarted }: { projectId: number; hasFiles: boolean; busy: boolean; onStarted: () => Promise<void> }) {
  const est = useApi<GenerationEstimate>(busy ? null : `/api/projects/${projectId}/generate/estimate`);
  const [starting, setStarting] = useState(false);

  async function start() {
    setStarting(true);
    try {
      await api(`/api/projects/${projectId}/generate/run`, { method: "POST", json: { confirm: true } });
      await onStarted();
    } catch (e) {
      toast.error((e as ClientApiError).message);
    } finally {
      setStarting(false);
    }
  }

  return (
    <Card className="space-y-4">
      <div className="max-w-2xl">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <FileText className="size-5" /> Generate review files
        </h2>
        <p className="text-sm text-muted-foreground">
          One skill file per feedback category (instructions for an AI reviewer, built from real comments and code), a ranked checklist for people, and a summary report. The wording is written by the model; every
          count, example and quote comes straight from your data. Files you have edited are never overwritten by a run, and older versions are kept.
        </p>
      </div>
      {busy ? (
        <p className="text-sm text-muted-foreground">A run is in progress.</p>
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
              <div className="text-sm text-muted-foreground">Files</div>
              <div className="text-2xl font-semibold">{est.data.files}</div>
              <div className="text-xs text-muted-foreground">
                {est.data.skills} skills, a checklist and a report{est.data.editedFiles ? `, ${est.data.editedFiles} edited (skipped)` : ""}
              </div>
            </div>
            <div className="rounded-xl bg-muted px-4 py-3">
              <div className="text-sm text-muted-foreground">Estimated cost</div>
              <div className="text-2xl font-semibold">~{money(est.data.costUsd)}</div>
              <div className="text-xs text-muted-foreground">
                skills on {est.data.strongModel}, the rest on {est.data.bulkModel}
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
          <p className="text-xs text-muted-foreground">Anonymized comment text and code (secrets, emails and @names removed) are sent to Gemini on Vertex AI. The estimate is approximate.</p>
          <Button onClick={start} disabled={starting || !est.data.budget.withinBudget}>
            <Play className="size-4" /> {starting ? "Starting..." : `Confirm and ${hasFiles ? "regenerate" : "generate"} (~${money(est.data.costUsd)})`}
          </Button>
        </>
      ) : null}
    </Card>
  );
}

function Files({ projectId, files }: { projectId: number; files: FileInfo[] }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Generated files ({files.length})</h2>
        <div className="flex gap-2">
          <Link href={`/projects/${projectId}/artifacts`}>
            <Button variant="outline" size="sm">
              Open in Artifacts (edit, history)
            </Button>
          </Link>
          <a href={`/api/projects/${projectId}/artifacts/zip`}>
            <Button variant="outline" size="sm">
              <Download className="size-4" /> Download all (ZIP)
            </Button>
          </a>
        </div>
      </div>
      <Card className="divide-y divide-border p-0">
        {files.map((f) => (
          <div key={f.id}>
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <button className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => setOpen(open === f.id ? null : f.id)} aria-expanded={open === f.id}>
                {open === f.id ? <ChevronDown className="size-4 shrink-0" /> : <ChevronRight className="size-4 shrink-0" />}
                <span className="truncate font-mono text-sm">{label(f)}</span>
                {f.validation.length > 0 && <Badge tone="warning">needs a look</Badge>}
                {f.source === "edited" && <Badge tone="info">edited</Badge>}
              </button>
              <span className="hidden text-xs text-muted-foreground sm:block">
                {f.basedOnComments != null ? `from ${f.basedOnComments.toLocaleString()} ${f.kind === "skill" ? "real comments" : "comments"} · ` : ""}v{f.version} · {formatDateTime(f.generatedAt)}
              </span>
              <a href={`/api/projects/${projectId}/artifacts/${f.id}/download`} aria-label={`Download ${label(f)}`} className="rounded-md p-1.5 text-muted-foreground hover:bg-muted">
                <Download className="size-4" />
              </a>
            </div>
            {open === f.id && <Preview projectId={projectId} id={f.id} problems={f.validation} />}
          </div>
        ))}
      </Card>
    </div>
  );
}

function Preview({ projectId, id, problems }: { projectId: number; id: number; problems: string[] }) {
  const { data, loading, error, refresh } = useApi<{ file: ArtifactRecord }>(`/api/projects/${projectId}/artifacts/${id}`);
  return (
    <div className="space-y-2 border-t border-border bg-muted/30 px-4 py-3">
      {problems.length > 0 && (
        <Notice tone="warning">
          <ul className="list-disc pl-4">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </Notice>
      )}
      {loading && !data ? <Loading /> : error && !data ? <ErrorState error={error} onRetry={refresh} title="Couldn't load this file" /> : <pre className="max-h-[32rem] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-background p-4 font-mono text-xs leading-5">{data?.file.content}</pre>}
    </div>
  );
}
