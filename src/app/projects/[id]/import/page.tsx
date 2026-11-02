"use client";

import { KeyRound, Play, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ImportProgress } from "@/components/import-progress";
import { useProject } from "@/components/project-context";
import { Stepper } from "@/components/stepper";
import { Button } from "@/components/ui/button";
import { Card, Notice, Stat } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/form";
import { api, ClientApiError, useApi } from "@/lib/api";
import { useJob } from "@/lib/use-job";
import { RANGES, formatDateTime, formatDuration, formatTime, sinceForRange, type Range } from "@/lib/utils";
import type { ImportEstimate } from "@/server/github/estimate";
import { estimateDuration } from "@/server/github/rate-limit";
import type { PublicSettings } from "@/server/settings";

/** Estimate adjusted for the optional enrichment toggle (2 extra calls per PR). */
function withEnrichment(est: ImportEstimate, enrich: boolean) {
  const enrichCalls = est.prsInScope * 2;
  const totalCalls = est.calls.prs + est.calls.reviewComments + est.calls.issueComments + (enrich ? enrichCalls : 0);
  const dur = (calls: number) =>
    estimateDuration({
      calls,
      remaining: est.quota.remaining,
      limit: est.quota.limit,
      resetAt: est.quota.resetAt ? new Date(est.quota.resetAt) : null,
      now: new Date(),
    });
  const base = dur(est.calls.prs + est.calls.reviewComments + est.calls.issueComments);
  const withIt = dur(est.calls.prs + est.calls.reviewComments + est.calls.issueComments + enrichCalls);
  return {
    totalCalls,
    seconds: (enrich ? withIt : base).seconds,
    waitSeconds: (enrich ? withIt : base).waitSeconds,
    enrichCalls,
    enrichExtraSeconds: withIt.seconds - base.seconds,
  };
}

function TokenDialog({ open, onOpenChange, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; onSaved: () => void }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const check = await api<{ limit: number }>("/api/github/test", { method: "POST", json: { token } });
      await api("/api/settings", { method: "PUT", json: { githubToken: token } });
      toast.success(`Token saved. Rate limit is now ${check.limit.toLocaleString()} requests/hour.`);
      setToken("");
      onOpenChange(false);
      onSaved();
    } catch (e) {
      setError((e as ClientApiError).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Add a GitHub token"
        description="Optional. A read-only token for public repos raises the limit from 60 to 5,000 requests/hour. It's stored encrypted on the server and never sent back to the browser."
      >
        <div className="space-y-3">
          <Field label="Personal access token" htmlFor="gh-token">
            <Input id="gh-token" type="password" autoComplete="off" placeholder="ghp_... or github_pat_..." value={token} onChange={(e) => setToken(e.target.value)} />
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
            <Button onClick={save} disabled={busy || !token.trim()}>
              {busy ? "Checking..." : "Verify and save"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default function ImportPage() {
  const { project, refresh } = useProject();
  const settings = useApi<PublicSettings>("/api/settings");
  const tokenSet = settings.data?.githubToken.set ?? false;

  // ---- live job state -------------------------------------------------------------
  const polled = project.importJob;
  const isActive = !!polled && ["queued", "running", "paused"].includes(polled.status);
  const live = useJob(isActive ? polled!.id : null);
  const job = live.job ?? polled;
  const liveStatus = live.job?.status;
  useEffect(() => {
    if (liveStatus && !["queued", "running", "paused"].includes(liveStatus)) void refresh();
  }, [liveStatus, refresh]);
  const active = !!job && ["queued", "running", "paused"].includes(job.status);

  async function control(action: "pause" | "resume" | "cancel" | "retry") {
    if (!job) return;
    try {
      await api(`/api/jobs/${job.id}/control`, { method: "POST", json: { action } });
      await refresh();
    } catch (e) {
      toast.error((e as ClientApiError).message);
    }
  }

  // ---- form + estimate -------------------------------------------------------------
  const [range, setRange] = useState<Range>("12m");
  const [maxPrs, setMaxPrs] = useState("300");
  const [baseBranch, setBaseBranch] = useState("");
  const [enrich, setEnrich] = useState(false);
  const [tokenOpen, setTokenOpen] = useState(false);

  const filters = useMemo(() => {
    const n = Number(maxPrs);
    return {
      since: sinceForRange(range),
      maxPrs: maxPrs.trim() && Number.isInteger(n) && n > 0 ? n : null,
      baseBranch: baseBranch.trim() || null,
    };
  }, [range, maxPrs, baseBranch]);
  const filterKey = JSON.stringify(filters);
  const maxPrsInvalid = maxPrs.trim() !== "" && !(Number.isInteger(Number(maxPrs)) && Number(maxPrs) > 0 && Number(maxPrs) <= 10000);

  const [estimate, setEstimate] = useState<{ data: ImportEstimate; key: string } | null>(null);
  const [estimating, setEstimating] = useState(false);
  const [estimateError, setEstimateError] = useState<ClientApiError | null>(null);
  const [starting, setStarting] = useState(false);

  async function runEstimate() {
    setEstimating(true);
    setEstimateError(null);
    const key = filterKey;
    try {
      const data = await api<ImportEstimate>(`/api/projects/${project.id}/estimate`, { method: "POST", json: { filters, enrich: false } });
      setEstimate({ data, key });
    } catch (e) {
      setEstimateError(e as ClientApiError);
    } finally {
      setEstimating(false);
    }
  }

  // Estimating costs a few API requests, so do it once on arrival (and on demand), not on every keystroke.
  const autoRan = useRef(false);
  useEffect(() => {
    if (!autoRan.current && !active && !maxPrsInvalid) {
      autoRan.current = true;
      void runEstimate();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const stale = !!estimate && estimate.key !== filterKey;
  const view = estimate ? withEnrichment(estimate.data, enrich) : null;
  const rateLimited = estimateError?.code === "rate_limited";
  const resetAt = (estimateError?.data as { resetAt?: string } | undefined)?.resetAt;

  async function start(mode: "import" | "sync") {
    setStarting(true);
    try {
      await api(`/api/projects/${project.id}/import`, {
        method: "POST",
        json: mode === "sync" ? { mode: "sync", filters: {} } : { mode: "import", filters, enrich, estimatedCalls: view?.totalCalls },
      });
      await refresh();
    } catch (e) {
      toast.error((e as ClientApiError).message);
    } finally {
      setStarting(false);
    }
  }

  const hasData = project.prCount > 0;

  return (
    <div className="space-y-6">
      <Stepper steps={project.pipeline} current="import" projectId={project.id} />

      {job && <ImportProgress job={job} logs={live.logs} connected={live.connected} onControl={control} />}

      {!active && (
        <>
          {hasData && (
            <Card className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="font-medium">
                  {project.prCount.toLocaleString()} PRs and {project.commentCount.toLocaleString()} comments imported
                </div>
                <div className="text-sm text-muted-foreground">Last sync {formatDateTime(project.lastSyncedAt)}</div>
              </div>
              <Button variant="outline" onClick={() => start("sync")} disabled={starting}>
                <RefreshCw className="size-4" /> Sync now
              </Button>
            </Card>
          )}

          <Card className="space-y-5">
            <h2 className="text-lg font-semibold">{hasData ? "Import with a different scope" : "Import scope"}</h2>
            <Field label="Public repository URL">
              <Input value={project.repoUrl} readOnly />
            </Field>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Date range" htmlFor="range">
                <Select id="range" value={range} onChange={(e) => setRange(e.target.value as Range)}>
                  {RANGES.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Max PRs" htmlFor="max-prs" hint={maxPrsInvalid ? <span className="text-danger">Enter a whole number from 1 to 10,000.</span> : "Newest first. Leave empty for no limit."}>
                <Input id="max-prs" inputMode="numeric" value={maxPrs} onChange={(e) => setMaxPrs(e.target.value)} aria-invalid={maxPrsInvalid} />
              </Field>
              <Field label="Base branch" htmlFor="base" hint="Empty = all branches.">
                <Input id="base" placeholder="main" value={baseBranch} onChange={(e) => setBaseBranch(e.target.value)} />
              </Field>
            </div>

            <label className="flex items-center gap-3 text-sm">
              <input type="checkbox" className="size-4 accent-black" checked={enrich} onChange={(e) => setEnrich(e.target.checked)} />
              Enrich with reviews and PR size (uses many more API calls)
            </label>

            {estimating && !estimate && <p className="text-sm text-muted-foreground">Estimating API calls...</p>}
            {estimateError && !rateLimited && (
              <Notice tone="danger">
                {estimateError.message}{" "}
                <button className="underline" onClick={runEstimate}>
                  Try again
                </button>
              </Notice>
            )}
            {rateLimited && (
              <Notice tone="warning">
                Anonymous rate limit reached{resetAt ? `; it resets at ${formatTime(resetAt)}` : ""}. You can still start the import: it will pause and resume automatically
                {tokenSet ? "." : ", or add a GitHub token to continue now."}
              </Notice>
            )}

            {view && estimate && (
              <div className={stale ? "opacity-50" : undefined}>
                <div className="grid gap-3 sm:grid-cols-3">
                  <Stat label="Estimated API calls" value={`~${view.totalCalls}`} />
                  <Stat label="Quota remaining" value={`${estimate.data.quota.remaining} / ${estimate.data.quota.limit}`} />
                  <Stat label="Estimated time" value={formatDuration(view.seconds)} />
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  {estimate.data.prsInScope.toLocaleString()} PRs
                  {estimate.data.scopeStart && ` since ${new Date(estimate.data.scopeStart).toLocaleDateString()}`}; about{" "}
                  {estimate.data.reviewComments.toLocaleString()} review comments and up to {estimate.data.issueComments.toLocaleString()} issue comments.
                  {view.waitSeconds > 0 && ` Includes ~${formatDuration(view.waitSeconds).replace("~", "")} waiting for the hourly quota to reset.`}
                </p>
              </div>
            )}
            {stale && (
              <Notice tone="info">
                Filters changed.{" "}
                <button className="font-medium underline" onClick={runEstimate} disabled={estimating || maxPrsInvalid}>
                  Update estimate
                </button>{" "}
                (costs about 3 API requests).
              </Notice>
            )}
            {view && estimate && !estimate.data.quota.authenticated && estimate.data.prsInScope > 0 && !enrich && (
              <Notice tone="warning">
                Enrichment would add about {view.enrichCalls.toLocaleString()} calls
                {view.enrichExtraSeconds > 3600 ? `, roughly ${formatDuration(view.enrichExtraSeconds).replace("~", "")} of waiting on the anonymous limit` : ""}.
              </Notice>
            )}

            <div className="flex flex-wrap gap-2">
              <Button
                onClick={() => start("import")}
                disabled={starting || maxPrsInvalid || estimating || (!estimate && !rateLimited) || stale}
                title={stale ? "Update the estimate first" : undefined}
              >
                <Play className="size-4" /> {starting ? "Starting..." : "Start import"}
              </Button>
              {!estimate && !estimating && !rateLimited && (
                <Button variant="outline" onClick={runEstimate} disabled={maxPrsInvalid}>
                  Estimate
                </Button>
              )}
              <Button variant="outline" onClick={() => setTokenOpen(true)}>
                <KeyRound className="size-4" /> {tokenSet ? `GitHub token set (••••${settings.data?.githubToken.last4})` : "Add GitHub token"}
              </Button>
            </div>
          </Card>
        </>
      )}

      <TokenDialog
        open={tokenOpen}
        onOpenChange={setTokenOpen}
        onSaved={() => {
          void settings.refresh();
          void runEstimate();
        }}
      />
    </div>
  );
}
