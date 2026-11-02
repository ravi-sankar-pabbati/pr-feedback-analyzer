"use client";

import { useParams } from "next/navigation";
import { Suspense } from "react";
import { CountBars, SizeChart } from "@/components/charts";
import { MetricStat, Section, UnavailableNote } from "@/components/metric-ui";
import { PrTable } from "@/components/pr-table";
import { EmptyState, ErrorState, Loading } from "@/components/state-views";
import { Stat } from "@/components/ui/card";
import { useApi } from "@/lib/api";
import { FilterBar, useMetricFilters } from "@/lib/metric-filters";
import { formatHours } from "@/lib/utils";
import type { FilterOptions, Velocity } from "@/server/metrics/queries";

function VelocityView() {
  const { id } = useParams<{ id: string }>();
  const filters = useMetricFilters();
  const data = useApi<Velocity>(`/api/projects/${id}/velocity?${filters.apiQuery}`);
  const options = useApi<FilterOptions>(`/api/projects/${id}/filters`);
  const v = data.data;
  const importHref = `/projects/${id}/import`;
  // The PR table ignores comment-only filters.
  const tableQuery = new URLSearchParams(filters.apiQuery);
  tableQuery.delete("category");
  tableQuery.delete("path");

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Velocity</h1>
      <FilterBar state={filters} options={options.data} mode="velocity" />

      {data.loading && !v ? (
        <Loading />
      ) : data.error && !v ? (
        <ErrorState error={data.error} onRetry={data.refresh} title="Couldn't load velocity metrics" />
      ) : v && v.prs.total === 0 ? (
        <EmptyState title="No pull requests in this range" description="Widen the date range or import more history." />
      ) : v ? (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Pull requests" value={v.prs.total.toLocaleString()} />
            <MetricStat label="Median time to merge" metric={v.timeToCloseMerged} format={() => formatHours(v.timeToCloseMerged.value?.medianHours)} />
            <MetricStat label="Median close (unmerged)" metric={v.timeToCloseUnmerged} format={() => formatHours(v.timeToCloseUnmerged.value?.medianHours)} />
            <MetricStat label="Median first response" metric={v.timeToFirstReview} format={() => formatHours(v.timeToFirstReview.value?.medianHours)} />
          </div>
          <p className="-mt-3 text-xs text-muted-foreground">
            {v.prs.merged} merged · {v.prs.closedUnmerged} closed without merging · {v.prs.open} still open (open PRs aren&apos;t counted in close times).
            {v.timeToCloseMerged.value && ` 90% of merged PRs closed within ${formatHours(v.timeToCloseMerged.value.p90Hours)}.`}
          </p>

          <div className="grid gap-6 lg:grid-cols-2">
            <Section title="Time to merge" subtitle="Merged PRs, opened to merged">
              {v.timeToCloseMerged.value ? <CountBars data={v.closeHistogram} /> : <UnavailableNote reason={v.timeToCloseMerged.reason} />}
            </Section>
            <Section title="Time to first response" subtitle={v.timeToFirstReview.quality === "approximate" ? "Approximate: earliest comment by a human other than the author" : "Opened to first review"}>
              {v.timeToFirstReview.value ? <CountBars data={v.firstReviewHistogram} color="#14130f" /> : <UnavailableNote reason={v.timeToFirstReview.reason} />}
            </Section>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Section title="Review rounds" subtitle="Review submissions by people other than the author">
              {v.reviewRounds.value ? (
                <>
                  <CountBars data={v.reviewRounds.value.distribution} />
                  <p className="mt-2 text-xs text-muted-foreground">Average {v.reviewRounds.value.meanRounds.toFixed(1)} per PR.</p>
                </>
              ) : (
                <UnavailableNote reason={v.reviewRounds.reason} importHref={importHref} />
              )}
            </Section>
            <Section title="By PR size" subtitle="Median times by lines changed (additions + deletions)">
              {v.sizeSegments.value ? (
                <SizeChart data={v.sizeSegments.value.map((s) => ({ label: `${s.key} (${s.prs})`, prs: s.prs, close: s.medianCloseHours, review: s.medianFirstReviewHours }))} />
              ) : (
                <UnavailableNote reason={v.sizeSegments.reason} importHref={importHref} />
              )}
            </Section>
          </div>

          <Section title="Pull requests">
            <PrTable projectId={id} query={tableQuery.toString()} />
          </Section>
        </>
      ) : null}
    </div>
  );
}

export default function VelocityPage() {
  return (
    <Suspense fallback={<Loading />}>
      <VelocityView />
    </Suspense>
  );
}
