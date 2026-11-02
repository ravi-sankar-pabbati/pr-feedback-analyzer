"use client";

import { Bot, ExternalLink, Play, RotateCcw, Undo2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { useProject } from "@/components/project-context";
import { EmptyState, ErrorState, Loading } from "@/components/state-views";
import { Stepper } from "@/components/stepper";
import { Button } from "@/components/ui/button";
import { Badge, Card, Notice, ProgressBar, Stat } from "@/components/ui/card";
import { api, useApi, type ClientApiError } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { ExcludedComment, FilterSummary } from "@/server/filter/service";
import type { JobView } from "@/server/jobs/view";

type View = "excluded" | "overridden";
interface Samples {
  rows: ExcludedComment[];
  total: number;
  page: number;
  pageSize: number;
}

const TYPE_LABEL: Record<string, string> = { issue: "conversation", review_comment: "inline", review: "review" };
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "0%");

export default function FilterPage() {
  const { project, refresh } = useProject();
  const step = project.pipeline.find((s) => s.key === "filter")!;
  const jobActive = step.status === "running" || step.status === "paused";
  const locked = step.status === "locked";

  const data = useApi<{ summary: FilterSummary; job: JobView | null }>(locked ? null : `/api/projects/${project.id}/filter`, {
    pollMs: jobActive ? 1500 : undefined,
  });
  const [starting, setStarting] = useState(false);

  async function run() {
    setStarting(true);
    try {
      await api(`/api/projects/${project.id}/filter/run`, { method: "POST" });
      await refresh();
      await data.refresh();
    } catch (e) {
      toast.error((e as ClientApiError).message);
    } finally {
      setStarting(false);
    }
  }

  const s = data.data?.summary;
  const job = project.filterJob;
  const everRun = !!s && s.filtered > 0;

  return (
    <div className="space-y-6">
      <Stepper steps={project.pipeline} current="filter" projectId={project.id} />

      {locked ? (
        <EmptyState
          title="Import the pull requests first"
          description="The filter works on imported comments. Finish the import step, then come back."
          action={
            <Link href={`/projects/${project.id}/import`}>
              <Button size="sm">Go to Import</Button>
            </Link>
          }
        />
      ) : data.loading && !s ? (
        <Loading />
      ) : data.error && !s ? (
        <ErrorState error={data.error} onRetry={data.refresh} title="Couldn't load the filter summary" />
      ) : s ? (
        <>
          <Card className="space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="max-w-xl">
                <h2 className="text-lg font-semibold">Filter noise and detect bots</h2>
                <p className="text-sm text-muted-foreground">
                  Removes comments that carry no review feedback (LGTM, thanks, bot status reports, commands like <code>/cla-check</code>) and marks which comments were written by
                  bots or AI reviewers. Rules are editable in{" "}
                  <Link href="/settings" className="text-accent underline">
                    Settings
                  </Link>
                  ; re-run the filter after changing them.
                </p>
              </div>
              <Button onClick={run} disabled={starting || jobActive}>
                {everRun ? <RotateCcw className="size-4" /> : <Play className="size-4" />}
                {jobActive ? "Running..." : everRun ? "Re-run filter" : "Run filter"}
              </Button>
            </div>
            {jobActive && job && <ProgressBar percent={job.percent} />}
            {step.status === "failed" && <Notice tone="danger">{step.detail ?? "The filter failed."} Run it again to retry.</Notice>}
            {everRun && s.unfiltered > 0 && (
              <Notice tone="warning">
                {s.unfiltered.toLocaleString()} comments were added since the last run. Re-run the filter to include them.
              </Notice>
            )}
          </Card>

          {!everRun ? (
            <EmptyState title="Not run yet" description={`${s.totalComments.toLocaleString()} comments are waiting to be filtered.`} />
          ) : (
            <Results projectId={project.id} s={s} onChanged={data.refresh} />
          )}
        </>
      ) : null}
    </div>
  );
}

function Results({ projectId, s, onChanged }: { projectId: number; s: FilterSummary; onChanged: () => Promise<void> }) {
  const [rule, setRule] = useState<string | null>(null);
  const [view, setView] = useState<View>("excluded");
  const [page, setPage] = useState(1);
  const qs = `view=${view}&page=${page}${rule ? `&rule=${encodeURIComponent(rule)}` : ""}`;
  const samples = useApi<Samples>(`/api/projects/${projectId}/filter/samples?${qs}`);
  const [busy, setBusy] = useState<number | null>(null);

  async function override(commentId: number, include: boolean | null) {
    setBusy(commentId);
    try {
      await api(`/api/projects/${projectId}/filter/override`, { method: "POST", json: { commentId, include } });
      await Promise.all([samples.refresh(), onChanged()]);
    } catch (e) {
      toast.error((e as ClientApiError).message);
    } finally {
      setBusy(null);
    }
  }

  const pages = samples.data ? Math.max(1, Math.ceil(samples.data.total / samples.data.pageSize)) : 1;

  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Comments" value={s.totalComments.toLocaleString()} />
        <Stat label="Excluded as noise" value={<>{s.noise.toLocaleString()}<span className="ml-2 text-base font-normal text-muted-foreground">{pct(s.noise, s.filtered)}</span></>} />
        <Stat label="From bots or AI" value={<>{s.bot.toLocaleString()}<span className="ml-2 text-base font-normal text-muted-foreground">{pct(s.bot, s.filtered)}</span></>} />
        <Stat label="Kept for analysis" value={s.substantive.toLocaleString()} />
      </div>
      <p className="-mt-3 text-xs text-muted-foreground">
        Kept: {s.humanKept.toLocaleString()} from people and {s.botKept.toLocaleString()} from bots (inline review findings).
        {s.overridden > 0 && ` ${s.overridden} decided by you.`}
      </p>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <h3 className="mb-3 font-semibold">Why comments were excluded</h3>
          {s.byRule.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing was excluded.</p>
          ) : (
            <ul className="space-y-1">
              {s.byRule.map((r) => (
                <li key={r.ruleId}>
                  <button
                    onClick={() => {
                      setRule(rule === r.ruleId ? null : r.ruleId);
                      setView("excluded");
                      setPage(1);
                    }}
                    className={cn("flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm hover:bg-muted", rule === r.ruleId && "bg-accent-soft")}
                  >
                    <span>{r.label}</span>
                    <span className="font-medium">{r.count.toLocaleString()}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <h3 className="mb-3 flex items-center gap-2 font-semibold">
            <Bot className="size-4" /> Bot and AI accounts
          </h3>
          {s.bots.length === 0 ? (
            <p className="text-sm text-muted-foreground">No bot accounts found.</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="text-left text-muted-foreground">
                <tr>
                  <th className="pb-2 font-medium">Account</th>
                  <th className="pb-2 text-right font-medium">Kept</th>
                  <th className="pb-2 text-right font-medium">Excluded</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {s.bots.map((b) => (
                  <tr key={b.author}>
                    <td className="py-1.5">{b.author}</td>
                    <td className="py-1.5 text-right">{b.kept.toLocaleString()}</td>
                    <td className="py-1.5 text-right">{b.excluded.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="mt-3 text-xs text-muted-foreground">
            Bots&apos; inline code comments count as review feedback; their status and summary comments are excluded.
          </p>
        </Card>
      </div>

      <Card className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-semibold">{view === "excluded" ? "Excluded comments" : "Comments you decided"}</h3>
          <div className="flex items-center gap-2 text-sm">
            {rule && (
              <button className="text-accent underline" onClick={() => setRule(null)}>
                Clear rule filter
              </button>
            )}
            <div className="inline-flex rounded-lg border border-border p-0.5">
              {(["excluded", "overridden"] as const).map((v) => (
                <button
                  key={v}
                  onClick={() => {
                    setView(v);
                    setPage(1);
                  }}
                  className={cn("rounded-md px-3 py-1", view === v ? "bg-primary text-primary-foreground" : "text-muted-foreground")}
                >
                  {v === "excluded" ? "Excluded" : "Decided by me"}
                </button>
              ))}
            </div>
          </div>
        </div>

        {samples.loading && !samples.data ? (
          <Loading />
        ) : samples.error && !samples.data ? (
          <ErrorState error={samples.error} onRetry={samples.refresh} />
        ) : samples.data && samples.data.rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{view === "excluded" ? "No excluded comments match." : "You haven't overridden any comments."}</p>
        ) : (
          <ul className="divide-y divide-border">
            {samples.data?.rows.map((c) => (
              <li key={c.id} className="flex items-start justify-between gap-4 py-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-medium">{c.author ?? "unknown"}</span>
                    {c.isBot && <Badge tone="warning">bot</Badge>}
                    <Badge>{TYPE_LABEL[c.type] ?? c.type}</Badge>
                    {c.ruleLabel && <Badge tone="info">{c.ruleLabel}</Badge>}
                    {c.override === 1 && <Badge tone="success">kept by you</Badge>}
                    {c.override === 0 && <Badge tone="danger">dropped by you</Badge>}
                    {c.htmlUrl && (
                      <a href={c.htmlUrl} target="_blank" rel="noreferrer" aria-label="Open on GitHub" className="text-muted-foreground hover:text-foreground">
                        <ExternalLink className="size-3.5" />
                      </a>
                    )}
                  </div>
                  <p className="line-clamp-3 whitespace-pre-wrap break-words text-sm text-muted-foreground">{c.snippet || "(empty)"}</p>
                </div>
                {view === "excluded" ? (
                  <Button variant="outline" size="sm" disabled={busy === c.id} onClick={() => override(c.id, true)}>
                    Include anyway
                  </Button>
                ) : (
                  <Button variant="outline" size="sm" disabled={busy === c.id} onClick={() => override(c.id, null)}>
                    <Undo2 className="size-4" /> Follow rules
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}

        {samples.data && samples.data.total > samples.data.pageSize && (
          <div className="flex items-center justify-between text-sm text-muted-foreground">
            <span>{samples.data.total.toLocaleString()} comments</span>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                Previous
              </Button>
              <span>
                Page {page} of {pages}
              </span>
              <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>
                Next
              </Button>
            </div>
          </div>
        )}
      </Card>
    </>
  );
}
