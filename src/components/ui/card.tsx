import * as React from "react";
import { cn } from "@/lib/utils";

export function Card({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("rounded-2xl border border-border bg-background p-5", className)} {...props} />;
}

export function Stat({
  label,
  value,
  badge,
  className,
}: {
  label: string;
  value: React.ReactNode;
  badge?: string;
  className?: string;
}) {
  return (
    <div className={cn("rounded-xl bg-muted px-4 py-3", className)}>
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        {label}
        {badge && <span className="rounded-full bg-warning-bg px-2 py-0.5 text-xs text-warning-fg">{badge}</span>}
      </div>
      <div className="mt-1 text-3xl font-semibold tracking-tight">{value}</div>
    </div>
  );
}

type Tone = "neutral" | "info" | "success" | "warning" | "danger";
const tones: Record<Tone, string> = {
  neutral: "bg-muted text-muted-foreground",
  info: "bg-accent-soft text-accent",
  success: "bg-green-100 text-success",
  warning: "bg-warning-bg text-warning-fg",
  danger: "bg-danger-bg text-danger",
};

export function Badge({ tone = "neutral", className, ...props }: React.HTMLAttributes<HTMLSpanElement> & { tone?: Tone }) {
  return <span className={cn("inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium", tones[tone], className)} {...props} />;
}

export function Notice({
  tone = "info",
  children,
  className,
}: {
  tone?: "info" | "warning" | "danger" | "success";
  children: React.ReactNode;
  className?: string;
}) {
  const t = { info: "bg-accent-soft text-accent", warning: "bg-warning-bg text-warning-fg", danger: "bg-danger-bg text-danger", success: "bg-green-100 text-success" }[tone];
  return <div className={cn("rounded-xl px-4 py-3 text-sm", t, className)}>{children}</div>;
}

export function ProgressBar({ percent, tone = "accent" }: { percent: number | null; tone?: "accent" | "warning" | "danger" | "success" }) {
  const color = { accent: "bg-accent", warning: "bg-warning-fg", danger: "bg-danger", success: "bg-success" }[tone];
  return (
    <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={percent ?? undefined} aria-valuemin={0} aria-valuemax={100}>
      <div className={cn("h-full transition-all duration-500", color, percent === null && "w-1/4 animate-pulse")} style={percent === null ? undefined : { width: `${percent}%` }} />
    </div>
  );
}
