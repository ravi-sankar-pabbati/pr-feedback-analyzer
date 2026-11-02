import { Check, ChevronRight } from "lucide-react";
import Link from "next/link";
import { Fragment } from "react";
import { cn } from "@/lib/utils";
import type { PipelineStep } from "@/server/pipeline";

/** The 6-step pipeline from the mockups. Only steps that are built and unlocked are links. */
export function Stepper({ steps, current, projectId }: { steps: PipelineStep[]; current: string; projectId: number }) {
  const hrefFor = (key: string) => (key === "import" || key === "filter" || key === "taxonomy" || key === "classify" || key === "cluster" || key === "generate" ? `/projects/${projectId}/${key}` : null);
  return (
    <ol className="flex flex-wrap items-center gap-x-2 gap-y-2 text-sm" aria-label="Pipeline">
      {steps.map((step, i) => {
        const isCurrent = step.key === current;
        const unavailable = step.status === "locked" || step.status === "coming-soon";
        const href = unavailable ? null : hrefFor(step.key);
        const circle = (
          <span
            className={cn(
              "flex size-7 items-center justify-center rounded-full border text-xs",
              isCurrent && "border-accent bg-accent-soft text-accent",
              step.status === "done" && !isCurrent && "border-success text-success",
              step.status === "failed" && "border-danger text-danger",
              !isCurrent && step.status !== "done" && step.status !== "failed" && "border-border text-muted-foreground",
            )}
          >
            {step.status === "done" ? <Check className="size-3.5" /> : i + 1}
          </span>
        );
        const content = (
          <span className={cn("flex items-center gap-2", isCurrent ? "font-medium text-accent" : unavailable ? "text-muted-foreground" : "text-foreground")}>
            {circle}
            {step.label}
          </span>
        );
        return (
          <Fragment key={step.key}>
            <li title={step.status === "coming-soon" ? "Coming soon" : step.status === "locked" ? "Finish the previous step first" : undefined}>
              {href ? <Link href={href}>{content}</Link> : content}
            </li>
            {i < steps.length - 1 && <ChevronRight className="size-4 text-muted-foreground" aria-hidden />}
          </Fragment>
        );
      })}
    </ol>
  );
}
