"use client";

import { Check, Clock, Gauge, Loader2, Minus, XCircle } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, Notice, ProgressBar } from "@/components/ui/card";
import type { JobLogLine } from "@/lib/use-job";
import { formatDuration, formatTime } from "@/lib/utils";
import type { JobView } from "@/server/jobs/view";

type JobAction = "pause" | "resume" | "cancel" | "retry";

interface StageStatus {
  status: "queued" | "running" | "done" | "skipped";
  fetched: number;
  page: number;
  pages: number | null;
}
interface Details {
  stages?: Record<string, StageStatus>;
  quota?: { limit: number; remaining: number; resetAt: string | null };
  authenticated?: boolean;
  skippedOutOfScope?: number;
}

const STAGES: { key: string; label: string; unit: string }[] = [
  { key: "prs", label: "Pull requests", unit: "fetched" },
  { key: "review_comments", label: "Review comments", unit: "saved" },
  { key: "issue_comments", label: "Issue comments", unit: "saved" },
  { key: "enrich", label: "Reviews and PR size", unit: "PRs enriched" },
];

function stageText(label: string, unit: string, s: StageStatus | undefined): string {
  if (!s || s.status === "queued") return `${label}: queued`;
  if (s.status === "skipped") return `${label}: skipped`;
  if (s.status === "running") {
    return s.pages ? `${label}: page ${Math.max(s.page, 1)} of ${s.pages}` : `${label}: page ${Math.max(s.page, 1)}...`;
  }
  const pages = s.pages ? ` (${s.pages} ${s.pages === 1 ? "page" : "pages"})` : "";
  return `${label}: ${s.fetched.toLocaleString()} ${unit}${pages}`;
}

function StageIcon({ status, waiting }: { status: StageStatus["status"] | undefined; waiting: boolean }) {
  if (status === "running" && waiting) return <Clock className="size-4 text-warning-fg" />;
  if (status === "done") return <Check className="size-4 text-success" />;
  if (status === "running") return <Loader2 className="size-4 animate-spin text-accent" />;
  if (status === "skipped") return <Minus className="size-4 text-muted-foreground" />;
  return <Clock className="size-4 text-muted-foreground" />;
}

function title(job: JobView): string {
  switch (job.status) {
    case "queued":
      return "Import queued";
    case "running":
      return job.stopRequested === "pause" ? "Pausing..." : job.stopRequested === "cancel" ? "Cancelling..." : "Import in progress";
    case "paused":
      return job.pausedUntil ? "Waiting for GitHub quota" : "Import paused";
    case "failed":
      return "Import failed";
    case "cancelled":
      return "Import cancelled";
    case "done":
      return "Import finished";
  }
}

export function ImportProgress({
  job,
  logs,
  connected,
  onControl,
}: {
  job: JobView;
  logs: JobLogLine[];
  connected: boolean;
  onControl: (action: JobAction) => Promise<void>;
}) {
  const [busy, setBusy] = useState<JobAction | null>(null);
  const details = (job.details ?? {}) as Details;
  const q = details.quota;
  const active = job.status === "queued" || job.status === "running" || job.status === "paused";

  async function act(action: JobAction) {
    setBusy(action);
    try {
      await onControl(action);
    } finally {
      setBusy(null);
    }
  }

  const bar = job.status === "failed" ? "danger" : job.status === "paused" ? "warning" : job.status === "done" ? "success" : "accent";

  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">{title(job)}</h2>
          {active && !connected && <p className="text-xs text-muted-foreground">Reconnecting to live updates...</p>}
        </div>
        <div className="flex gap-2">
          {(job.status === "running" || job.status === "queued") && job.stopRequested !== "pause" && (
            <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => act("pause")}>
              Pause
            </Button>
          )}
          {(job.status === "paused" || (job.status === "running" && job.stopRequested === "pause")) && (
            <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => act("resume")}>
              Resume
            </Button>
          )}
          {active && (
            <Button variant="outline" size="sm" disabled={busy !== null || job.stopRequested === "cancel"} onClick={() => act("cancel")}>
              Cancel
            </Button>
          )}
          {(job.status === "failed" || job.status === "cancelled") && (
            <Button size="sm" disabled={busy !== null} onClick={() => act("retry")}>
              {job.status === "failed" ? "Retry" : "Start over"}
            </Button>
          )}
        </div>
      </div>

      <ProgressBar percent={job.status === "done" ? 100 : job.percent} tone={bar} />
      <p className="-mt-2 text-xs text-muted-foreground">
        {job.progressCurrent} of ~{Math.max(job.progressTotal, job.progressCurrent)} API calls
        {job.status === "running" && job.etaSeconds != null && ` · about ${formatDuration(job.etaSeconds).replace("~", "")} left`}
        {job.failedItems > 0 && ` · ${job.failedItems} items skipped`}
      </p>

      <ul className="space-y-2.5 text-sm">
        {STAGES.filter((s) => s.key !== "enrich" || details.stages?.enrich?.status !== "skipped").map((s) => {
          const st = details.stages?.[s.key];
          return (
            <li key={s.key} className="flex items-center gap-3">
              <StageIcon status={st?.status} waiting={job.status === "paused"} />
              <span className={st?.status === "queued" || !st ? "text-muted-foreground" : ""}>{stageText(s.label, s.unit, st)}</span>
            </li>
          );
        })}
        {q && (
          <li className="flex items-center gap-3 text-muted-foreground">
            <Gauge className="size-4" />
            <span>
              {details.authenticated
                ? `${active ? "Quota" : "Quota when it finished"}: ${q.remaining.toLocaleString()} of ${q.limit.toLocaleString()} requests left (token).`
                : `${active ? "Quota" : "Quota when it finished"}: ${q.remaining} of ${q.limit} requests left.`}{" "}
              {active && q.resetAt && `Resets at ${formatTime(q.resetAt)}.`}{" "}
              {!details.authenticated && active && "The job pauses and resumes on its own if it runs out."}
            </span>
          </li>
        )}
      </ul>

      {job.status === "paused" && job.pausedUntil && (
        <Notice tone="warning">
          {details.authenticated ? "GitHub rate limit reached" : "Anonymous rate limit reached"}; resuming automatically at{" "}
          <strong>{formatTime(job.pausedUntil)}</strong>. You can close this page; progress is saved.
        </Notice>
      )}
      {job.status === "queued" && (
        <Notice tone="info">Waiting for the background worker. If this doesn&apos;t start within a few seconds, make sure the app was started with <code>npm run dev</code>.</Notice>
      )}
      {job.status === "failed" && (
        <Notice tone="danger" >
          <div className="flex items-start gap-2">
            <XCircle className="mt-0.5 size-4 shrink-0" />
            <span>{job.error ?? "The import failed."} Progress is saved, so Retry continues where it stopped.</span>
          </div>
        </Notice>
      )}
      {job.status === "done" && Object.values(details.stages ?? {}).every((st) => st.fetched === 0) && (
        <p className="text-sm text-muted-foreground">Nothing new since the last sync.</p>
      )}
      {job.status === "done" && (details.skippedOutOfScope ?? 0) > 0 && (
        <p className="text-xs text-muted-foreground">
          {details.skippedOutOfScope?.toLocaleString()} comments belonged to PRs or issues outside the chosen scope and were skipped.
        </p>
      )}

      {logs.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">Activity log</summary>
          <pre className="mt-2 max-h-48 overflow-auto rounded-lg bg-muted p-3 text-xs leading-relaxed whitespace-pre-wrap">
            {logs.map((l) => `${formatTime(l.at)} ${l.level === "info" ? "" : `[${l.level}] `}${l.message}`).join("\n")}
          </pre>
        </details>
      )}
    </Card>
  );
}
