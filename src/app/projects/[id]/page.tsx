"use client";

import { ArrowRight, Check, Circle, Lock, XCircle } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useProject } from "@/components/project-context";
import { Stepper } from "@/components/stepper";
import { Button } from "@/components/ui/button";
import { Badge, Card, Stat } from "@/components/ui/card";
import { api, type ClientApiError } from "@/lib/api";
import { formatDateTime } from "@/lib/utils";
import type { StepStatus } from "@/server/pipeline";

const STATUS_LABEL: Record<StepStatus, { text: string; tone: "neutral" | "info" | "success" | "warning" | "danger" }> = {
  ready: { text: "Ready", tone: "info" },
  running: { text: "Running", tone: "info" },
  paused: { text: "Paused", tone: "warning" },
  failed: { text: "Failed", tone: "danger" },
  done: { text: "Done", tone: "success" },
  locked: { text: "Locked", tone: "neutral" },
  "coming-soon": { text: "Coming soon", tone: "neutral" },
};

const STEP_BLURB: Record<string, string> = {
  import: "Fetch pull requests, review comments and conversation comments from GitHub.",
  filter: "Drop noise (LGTM, thanks, bot boilerplate) and flag bot-authored comments.",
  taxonomy: "Let the LLM propose feedback categories; edit them and lock the taxonomy.",
  classify: "Assign every substantive comment a category, severity and confidence.",
  cluster: "Group similar comments to find mistakes that keep recurring.",
  generate: "Produce skill files, a review checklist and a summary report.",
};

export default function ProjectOverviewPage() {
  const router = useRouter();
  const { project } = useProject();
  const active = project.pipeline.find((s) => s.status === "running" || s.status === "paused" || s.status === "ready" || s.status === "failed");

  async function remove() {
    if (!confirm(`Delete ${project.owner}/${project.name} and all its imported data?`)) return;
    try {
      await api(`/api/projects/${project.id}`, { method: "DELETE" });
      toast.success("Project deleted");
      router.push("/projects");
    } catch (e) {
      toast.error((e as ClientApiError).message);
    }
  }

  return (
    <div className="space-y-6">
      <Stepper steps={project.pipeline} current={active?.key ?? "import"} projectId={project.id} />

      <div className="grid grid-cols-3 gap-3">
        <Stat label="Pull requests" value={project.prCount.toLocaleString()} />
        <Stat label="Comments" value={project.commentCount.toLocaleString()} />
        <Stat label="Last sync" value={<span className="text-lg">{project.lastSyncedAt ? formatDateTime(project.lastSyncedAt) : "never"}</span>} />
      </div>

      <Card className="divide-y divide-border p-0">
        {project.pipeline.map((step, i) => {
          const s = STATUS_LABEL[step.status];
          const unavailable = step.status === "locked" || step.status === "coming-soon";
          return (
            <div key={step.key} className="flex items-center gap-4 px-5 py-4">
              <span className="flex size-7 shrink-0 items-center justify-center rounded-full border border-border text-xs text-muted-foreground">
                {step.status === "done" ? <Check className="size-4 text-success" /> : step.status === "failed" ? <XCircle className="size-4 text-danger" /> : unavailable ? <Lock className="size-3.5" /> : <Circle className="size-3.5" />}
                <span className="sr-only">{i + 1}</span>
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-medium">{step.label}</span>
                  <Badge tone={s.tone}>{s.text}</Badge>
                </div>
                <p className="text-sm text-muted-foreground">{step.detail ?? STEP_BLURB[step.key]}</p>
              </div>
              {(step.key === "import" || step.key === "filter" || step.key === "taxonomy" || step.key === "classify") && step.status !== "locked" && (
                <Link href={`/projects/${project.id}/${step.key}`}>
                  <Button variant={step.status === "done" ? "outline" : "primary"} size="sm">
                    {step.status === "done" ? "Open" : step.status === "running" || step.status === "paused" ? "View progress" : step.key === "import" ? "Set up import" : step.key === "filter" ? "Run filter" : step.key === "taxonomy" ? "Review taxonomy" : "Classify"}{" "}
                    <ArrowRight className="size-4" />
                  </Button>
                </Link>
              )}
            </div>
          );
        })}
      </Card>

      <div className="flex justify-end">
        <Button variant="danger" size="sm" onClick={remove}>
          Delete project
        </Button>
      </div>
    </div>
  );
}
