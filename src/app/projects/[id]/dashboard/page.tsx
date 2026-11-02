"use client";

import { ChevronRight, Gauge } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Suspense } from "react";
import { HumanBotBars, RankBars, TrendChart } from "@/components/charts";
import { MetricStat, Section, UnavailableNote } from "@/components/metric-ui";
import { useProject } from "@/components/project-context";
import { EmptyState, ErrorState, Loading } from "@/components/state-views";
import { Button } from "@/components/ui/button";
import { Stat } from "@/components/ui/card";
import { useApi } from "@/lib/api";
import { FilterBar, useMetricFilters } from "@/lib/metric-filters";
import { formatHours } from "@/lib/utils";
import type { dashboard } from "@/server/metrics/queries";
import type { FilterOptions } from "@/server/metrics/queries";

type DashboardData = ReturnType<typeof dashboard>;

function Dashboard() {
  const { id } = useParams<{ id: string }>();
  const { project } = useProject();
  const filters = useMetricFilters();
  const data = useApi<DashboardData>(`/api/projects/${id}/dashboard?${filters.apiQuery}`);
  const options = useApi<FilterOptions>(`/api/projects/${id}/filters`);
  const d = data.data;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Dashboard</h1>
      </div>
      <FilterBar state={filters} options={options.data} mode="dashboard" />

      {data.loading && !d ? (
        <Loading />
      ) : data.error && !d ? (
        <ErrorState error={data.error} onRetry={data.refresh} title="Couldn't load the dashboard" />
      ) : d ? (
        <DashboardBody d={d} projectId={id} filtered={filters.active} onReset={filters.reset} hasImported={project.prCount > 0} rangeLimited={filters.range !== "all"} onAllTime={() => filters.set({ range: "all" })} />
      ) : null}
    </div>
  );
}

function DashboardBody({
  d,
  projectId,
  filtered,
  onReset,
  hasImported,
  rangeLimited,
  onAllTime,
}: {
  d: DashboardData;
  projectId: string;
  filtered: boolean;
  onReset: () => void;
  hasImported: boolean;
  rangeLimited: boolean;
  onAllTime: () => void;
}) {
  const v = d.velocity;
  if (d.counts.total === 0 && v.prs.total === 0) {
    // Data exists but the default "last 12 months" window excludes all of it: say so instead of "No data yet".
    if (hasImported && rangeLimited && !filtered) {
      return (
        <EmptyState
          title="Nothing in this date range"
          description="This repository has imported data, but none of it falls inside the selected date range."
          action={
            <Button size="sm" onClick={onAllTime}>
              Show all time
            </Button>
          }
        />
      );
    }
    return filtered ? (
      <EmptyState
        title="Nothing matches these filters"
        description="Try a wider date range or clear the author, category or path filters."
        action={
          <Button variant="outline" size="sm" onClick={onReset}>
            Reset filters
          </Button>
        }
      />
    ) : (
      <EmptyState
        title="No data yet"
        description="Import this repository's pull requests to see feedback and velocity metrics."
        action={
          <Link href={`/projects/${projectId}/import`}>
            <Button size="sm">Go to Import</Button>
          </Link>
        }
      />
    );
  }

  const categoryData = d.categories.rows.map((r) => ({ label: r.category, human: r.human, bot: r.bot }));
  const botData = d.botAuthors.map((b) => ({ label: b.author, value: b.count }));
  const areaData = d.areas.map((a) => ({ label: a.area, human: a.human, bot: a.bot }));

  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Comments analyzed" value={d.counts.total.toLocaleString()} />
        <Stat label="AI-authored" value={d.counts.aiSharePct === null ? "-" : `${Math.round(d.counts.aiSharePct)}%`} />
        <MetricStat label="Median time to close" metric={v.timeToCloseMerged} format={() => formatHours(v.timeToCloseMerged.value?.medianHours)} />
        <MetricStat label="First response" metric={v.timeToFirstReview} format={() => formatHours(v.timeToFirstReview.value?.medianHours)} />
      </div>

      <Section
        title="Feedback by category"
        subtitle={d.categories.classified ? `${d.categories.classified.toLocaleString()} classified comments` : undefined}
      >
        {categoryData.length ? (
          <HumanBotBars data={categoryData} labelWidth={170} />
        ) : (
          <UnavailableNote reason="Categories appear after comments are classified. Taxonomy and classification arrive with specs 07 and 08." />
        )}
      </Section>

      <Section title="Comments over time" subtitle={d.trend.granularity === "week" ? "Per week" : "Per day"}>
        {d.trend.points.length ? <TrendChart data={d.trend.points} /> : <p className="text-sm text-muted-foreground">No comments in this range.</p>}
      </Section>

      <div className="grid gap-6 lg:grid-cols-2">
        <Section title="Most active AI reviewers" subtitle="Bot and AI accounts by number of comments">
          {botData.length ? <RankBars data={botData} labelWidth={200} /> : <p className="text-sm text-muted-foreground">No bot or AI comments in this range.</p>}
        </Section>
        <Section title="Where feedback lands" subtitle="Inline comments by code area">
          {areaData.length ? <HumanBotBars data={areaData} labelWidth={150} /> : <p className="text-sm text-muted-foreground">No inline comments in this range.</p>}
        </Section>
      </div>

      <Section title="Top repeated mistakes">
        {d.repeatedMistakes.length ? (
          <ul className="divide-y divide-border">
            {d.repeatedMistakes.map((m) => (
              <li key={m.id}>
                <Link href={`/projects/${projectId}/cluster`} className="flex items-center justify-between gap-3 py-3 text-sm hover:bg-muted/40">
                  <span className="font-medium">{m.title}</span>
                  <span className="flex items-center gap-4 text-muted-foreground">
                    {m.category}
                    <span className="text-foreground">
                      {m.comments} comments · {m.prs} PRs
                    </span>
                    <ChevronRight className="size-4" />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <UnavailableNote reason="Repeated mistakes appear after comments are classified and grouped (the Cluster step)." />
        )}
      </Section>

      <Section
        title="Velocity summary"
        action={
          <Link href={`/projects/${projectId}/velocity`} className="flex items-center gap-1 text-sm font-medium text-accent hover:underline">
            <Gauge className="size-4" /> Open velocity
          </Link>
        }
      >
        <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-5">
          <Fact label="PRs in range" value={v.prs.total.toLocaleString()} />
          <Fact label="Merged" value={v.prs.merged.toLocaleString()} />
          <Fact label="Closed unmerged" value={v.prs.closedUnmerged.toLocaleString()} />
          <Fact label="Still open" value={v.prs.open.toLocaleString()} />
          <Fact label="Median close (unmerged)" value={formatHours(v.timeToCloseUnmerged.value?.medianHours)} />
        </dl>
      </Section>
    </>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-lg font-semibold">{value}</dd>
    </div>
  );
}

export default function DashboardPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Dashboard />
    </Suspense>
  );
}
