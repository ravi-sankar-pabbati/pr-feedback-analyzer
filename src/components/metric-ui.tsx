"use client";

import { Info } from "lucide-react";
import Link from "next/link";
import { Stat } from "@/components/ui/card";
import type { Metric } from "@/server/metrics/stats";
import { cn } from "@/lib/utils";

/** Stat tile that labels approximate / unavailable metrics (PRD B8) and explains why on hover. */
export function MetricStat({
  label,
  metric,
  format,
  className,
}: {
  label: string;
  metric: Metric<unknown>;
  format: () => React.ReactNode;
  className?: string;
}) {
  const unavailable = metric.quality === "unavailable";
  return (
    <div title={metric.reason ?? undefined} className={cn(unavailable && "opacity-80")}>
      <Stat
        className={className}
        label={label}
        badge={metric.quality === "approximate" ? "approx." : undefined}
        value={unavailable ? <span className="text-xl text-muted-foreground">n/a</span> : format()}
      />
    </div>
  );
}

/** Card body shown in place of a chart whose data can't be computed in the current mode. */
export function UnavailableNote({ reason, importHref }: { reason: string | null; importHref?: string }) {
  return (
    <div className="flex items-start gap-3 rounded-xl bg-muted p-4 text-sm text-muted-foreground">
      <Info className="mt-0.5 size-4 shrink-0" />
      <div>
        <p>{reason ?? "Not available."}</p>
        {importHref && (
          <Link href={importHref} className="mt-1 inline-block font-medium text-accent hover:underline">
            Go to Import
          </Link>
        )}
      </div>
    </div>
  );
}

export function Section({ title, subtitle, action, children }: { title: string; subtitle?: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-border p-5">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">{title}</h2>
          {subtitle && <p className="text-sm text-muted-foreground">{subtitle}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}
