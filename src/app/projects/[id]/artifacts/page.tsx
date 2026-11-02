"use client";

import { ClipboardCheck, Download, FileText, History, Pencil, RefreshCw, RotateCcw, Eye, Save, ScrollText } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Markdown } from "@/components/markdown";
import { useProject } from "@/components/project-context";
import { EmptyState, ErrorState, Loading } from "@/components/state-views";
import { Button } from "@/components/ui/button";
import { Badge, Notice, ProgressBar } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/form";
import { api, useApi, type ClientApiError } from "@/lib/api";
import { useJob } from "@/lib/use-job";
import { cn, formatDateTime } from "@/lib/utils";
import type { ArtifactRecord, GenerationEstimate } from "@/server/artifacts/service";
import { validateSkillMarkdown } from "@/server/artifacts/skill-validate";
import type { JobView } from "@/server/jobs/view";
import type { BudgetStatus } from "@/server/llm/usage";

type FileInfo = Omit<ArtifactRecord, "content"> & { chars: number };
interface GenerateStatus {
  job: JobView | null;
  files: FileInfo[];
  budget: BudgetStatus;
}
interface FileDetail {
  file: ArtifactRecord;
  versions: (Omit<ArtifactRecord, "content"> & { chars: number })[];
}

const keyOf = (f: Pick<FileInfo, "kind" | "slug">) => `${f.kind}/${f.slug}`;
const title = (f: Pick<FileInfo, "kind" | "slug">) => (f.kind === "skill" ? `${f.slug}/SKILL.md` : f.kind === "checklist" ? "CHECKLIST.md" : "REPORT.md");
const sidebarName = (f: Pick<FileInfo, "kind" | "slug">) => (f.kind === "report" ? "Summary report" : f.kind === "checklist" ? "Review checklist" : f.slug);
const money = (n: number) => `$${n < 0.01 ? n.toFixed(4) : n.toFixed(2)}`;
const SKILLS_SHOWN = 5;

export default function ArtifactsPage() {
  const { project, refresh: refreshProject } = useProject();
  const step = project.pipeline.find((s) => s.key === "generate")!;
  const locked = step.status === "locked";
  const running = step.status === "running" || step.status === "paused";
  const status = useApi<GenerateStatus>(locked ? null : `/api/projects/${project.id}/generate`, { pollMs: running ? 2500 : undefined });
  const files = useMemo(() => status.data?.files ?? [], [status.data]);

  const [selected, setSelected] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [dirty, setDirty] = useState(false);

  const current = files.find((f) => keyOf(f) === selected) ?? files[0] ?? null;
  const skills = files.filter((f) => f.kind === "skill");
  const visibleSkills = showAll || skills.length <= SKILLS_SHOWN + 1 ? skills : skills.slice(0, SKILLS_SHOWN);

  // warn before closing the tab with unsaved edits
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  function choose(f: FileInfo) {
    if (dirty && !confirm("You have unsaved changes in this file. Discard them?")) return;
    setDirty(false);
    setSelected(keyOf(f));
  }

  async function reload() {
    await Promise.all([status.refresh(), refreshProject()]);
  }

  if (locked || (status.data && files.length === 0 && !running)) {
    return (
      <EmptyState
        title="Nothing generated yet"
        description="Skill files, the checklist and the summary report appear here once they have been generated."
        action={
          <Link href={`/projects/${project.id}/generate`}>
            <Button size="sm">{locked ? "See the pipeline" : "Go to Generate"}</Button>
          </Link>
        }
      />
    );
  }
  if (status.loading && !status.data) return <Loading />;
  if (status.error && !status.data) return <ErrorState error={status.error} onRetry={status.refresh} title="Couldn't load the generated files" />;

  const SideItem = ({ f, icon }: { f: FileInfo; icon: React.ReactNode }) => (
    <button
      onClick={() => choose(f)}
      aria-current={current && keyOf(current) === keyOf(f) ? "true" : undefined}
      className={cn("flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm", current && keyOf(current) === keyOf(f) ? "bg-accent-soft font-medium text-accent" : "hover:bg-muted")}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{sidebarName(f)}</span>
      {f.validation.length > 0 && <span className="size-2 shrink-0 rounded-full bg-warning-fg" title="Needs a look" />}
      {f.source === "edited" && <Badge tone="info">edited</Badge>}
    </button>
  );

  return (
    <div className="grid gap-6 md:grid-cols-[16rem_1fr]">
      <aside className="space-y-4">
        <div>
          <h2 className="px-3 pb-1 text-sm text-muted-foreground">Reports</h2>
          {files.filter((f) => f.kind !== "skill").map((f) => <SideItem key={f.id} f={f} icon={f.kind === "report" ? <FileText className="size-4 shrink-0" /> : <ClipboardCheck className="size-4 shrink-0" />} />)}
        </div>
        <div>
          <h2 className="px-3 pb-1 text-sm text-muted-foreground">Skill files ({skills.length})</h2>
          {visibleSkills.map((f) => <SideItem key={f.id} f={f} icon={<ScrollText className="size-4 shrink-0" />} />)}
          {skills.length > visibleSkills.length && (
            <button className="w-full px-3 py-2 text-left text-sm text-muted-foreground hover:text-foreground" onClick={() => setShowAll(true)}>
              {skills.length - visibleSkills.length} more
            </button>
          )}
          {showAll && skills.length > SKILLS_SHOWN + 1 && (
            <button className="w-full px-3 py-2 text-left text-sm text-muted-foreground hover:text-foreground" onClick={() => setShowAll(false)}>
              Show fewer
            </button>
          )}
        </div>
        <a href={`/api/projects/${project.id}/artifacts/zip`} className="block">
          <Button variant="outline" className="w-full">
            <Download className="size-4" /> Download all (ZIP)
          </Button>
        </a>
        <Link href={`/projects/${project.id}/generate`} className="block px-1 text-xs text-muted-foreground underline">
          Regenerate everything on the Generate step
        </Link>
      </aside>

      <main className="min-w-0">
        {status.data?.job && (status.data.job.status === "running" || status.data.job.status === "queued") && <JobBanner job={status.data.job} onDone={reload} />}
        {current && <Viewer key={keyOf(current)} projectId={project.id} info={current} onDirty={setDirty} onChanged={reload} />}
      </main>
    </div>
  );
}

function JobBanner({ job, onDone }: { job: JobView; onDone: () => Promise<void> }) {
  const live = useJob(job.id);
  const j = live.job ?? job;
  const finished = useRef(false);
  useEffect(() => {
    if (!finished.current && (j.status === "done" || j.status === "failed" || j.status === "cancelled")) {
      finished.current = true;
      void onDone();
    }
  }, [j.status, onDone]);
  return (
    <div className="mb-4 space-y-2 rounded-xl border border-border px-4 py-3 text-sm">
      <div className="font-medium">Writing files...</div>
      <ProgressBar percent={j.percent} />
      <div className="text-xs text-muted-foreground">
        {j.progressCurrent} of {j.progressTotal} files
      </div>
    </div>
  );
}

function Viewer({ projectId, info, onDirty, onChanged }: { projectId: number; info: FileInfo; onDirty: (d: boolean) => void; onChanged: () => Promise<void> }) {
  const [mode, setMode] = useState<"edit" | "preview">("preview");
  const [draft, setDraft] = useState<string | null>(null);
  const [viewId, setViewId] = useState<number | null>(null); // a historical version being viewed
  const [showHistory, setShowHistory] = useState(false);
  const [saving, setSaving] = useState(false);
  const [regen, setRegen] = useState(false);

  const detail = useApi<FileDetail>(`/api/projects/${projectId}/artifacts/${viewId ?? info.id}`);
  const d = detail.data;
  const viewingOld = viewId !== null && d !== null && d.file.id !== info.id;
  const content = d?.file.content ?? "";
  const text = draft ?? content;
  const dirty = draft !== null && draft !== content;
  const problems = useMemo(() => (info.kind === "skill" && d ? validateSkillMarkdown(text) : []), [info.kind, d, text]);

  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);

  async function save() {
    if (draft === null) return;
    setSaving(true);
    try {
      await api(`/api/projects/${projectId}/artifacts/${info.id}`, { method: "PUT", json: { content: draft, baseVersion: info.version } });
      toast.success("Saved as a new version");
      setDraft(null);
      await onChanged();
      await detail.refresh();
    } catch (e) {
      toast.error((e as ClientApiError).message);
    } finally {
      setSaving(false);
    }
  }

  async function restore(id: number) {
    if (dirty && !confirm("Restoring replaces what you are editing. Discard your unsaved changes?")) return;
    try {
      await api(`/api/projects/${projectId}/artifacts/${id}/restore`, { method: "POST" });
      toast.success("Restored as a new version");
      setDraft(null);
      setViewId(null);
      await onChanged();
      await detail.refresh();
    } catch (e) {
      toast.error((e as ClientApiError).message);
    }
  }

  function startEdit() {
    setMode("edit");
    if (draft === null) setDraft(content);
  }

  if (detail.loading && !d) return <Loading />;
  if (detail.error && !d) return <ErrorState error={detail.error} onRetry={detail.refresh} title="Couldn't load this file" />;
  if (!d) return null;

  return (
    <div className="space-y-4">
      <h1 className="break-all text-xl font-semibold">{title(info)}</h1>

      <div className="flex flex-wrap items-center gap-2">
        <Button variant={mode === "edit" ? "outline" : "ghost"} className={cn(mode === "edit" && "bg-muted")} disabled={viewingOld} onClick={startEdit}>
          <Pencil className="size-4" /> Edit
        </Button>
        <Button variant={mode === "preview" ? "outline" : "ghost"} className={cn(mode === "preview" && "bg-muted")} onClick={() => setMode("preview")}>
          <Eye className="size-4" /> Preview
        </Button>
        <Button variant="outline" onClick={() => setRegen(true)}>
          <RefreshCw className="size-4" /> Regenerate
        </Button>
        <a href={`/api/projects/${projectId}/artifacts/${d.file.id}/download`}>
          <Button variant="outline">
            <Download className="size-4" /> Download
          </Button>
        </a>
        <Button variant={showHistory ? "outline" : "ghost"} onClick={() => setShowHistory(!showHistory)}>
          <History className="size-4" /> History ({d.versions.length})
        </Button>
        {dirty && (
          <Button onClick={save} disabled={saving} className="ml-auto">
            <Save className="size-4" /> {saving ? "Saving..." : "Save"}
          </Button>
        )}
      </div>

      {viewingOld && (
        <Notice tone="warning" className="flex flex-wrap items-center justify-between gap-3">
          <span>
            You are looking at version {d.file.version} from {formatDateTime(d.file.generatedAt)}, not the current one.
          </span>
          <span className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => setViewId(null)}>
              Back to current
            </Button>
            <Button size="sm" onClick={() => restore(d.file.id)}>
              <RotateCcw className="size-4" /> Restore this version
            </Button>
          </span>
        </Notice>
      )}

      {showHistory && <HistoryList versions={d.versions} currentId={info.id} viewingId={d.file.id} onView={(id) => { setViewId(id === info.id ? null : id); setMode("preview"); }} onRestore={restore} />}

      {problems.length > 0 && (
        <Notice tone="warning">
          <div className="mb-1 font-medium">This skill file does not follow the template:</div>
          <ul className="list-disc pl-5">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </Notice>
      )}

      {mode === "edit" && !viewingOld ? (
        <Textarea aria-label={`Edit ${title(info)}`} className="h-[60vh] w-full resize-y text-[13px] leading-6" spellCheck={false} value={text} onChange={(e) => setDraft(e.target.value)} />
      ) : (
        <div className="min-h-40 rounded-xl border border-border bg-background p-5 text-sm">{viewingOld || !dirty ? <Markdown>{stripFrontmatter(d.file.content)}</Markdown> : <Markdown>{stripFrontmatter(text)}</Markdown>}</div>
      )}

      <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
        <span>
          {d.file.basedOnComments != null
            ? d.file.kind === "skill"
              ? `Generated from ${d.file.basedOnComments.toLocaleString()} real comments and diff hunks`
              : `Generated from ${d.file.basedOnComments.toLocaleString()} ${d.file.kind === "report" ? "analysed comments" : "comments in the repeated mistakes"}`
            : "Generated file"}{" "}
          · version {d.file.version}
          {d.file.source === "edited" ? " (edited)" : ""}
        </span>
        {dirty && (
          <span className="flex items-center gap-1 text-warning-fg">
            <Pencil className="size-3.5" /> Edited, not yet saved
          </span>
        )}
      </p>

      <RegenerateDialog open={regen} onClose={() => setRegen(false)} projectId={projectId} info={info} edited={d.file.source === "edited" && !viewingOld} unsaved={dirty} onStarted={async () => { setDraft(null); setViewId(null); setRegen(false); await onChanged(); }} />
    </div>
  );
}

/** The model's SKILL.md frontmatter is shown as plain text in Edit mode; in the rendered view it is just metadata. */
function stripFrontmatter(md: string): string {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(md);
  if (!m) return md;
  const name = /^name:\s*(.+)$/m.exec(m[1])?.[1];
  const desc = /^description:\s*(.+)$/m.exec(m[1])?.[1];
  return `${name ? `# ${name}\n\n` : ""}${desc ? `_${desc}_\n\n` : ""}${md.slice(m[0].length)}`;
}

function HistoryList({ versions, currentId, viewingId, onView, onRestore }: { versions: FileDetail["versions"]; currentId: number; viewingId: number; onView: (id: number) => void; onRestore: (id: number) => void }) {
  return (
    <ul className="divide-y divide-border rounded-xl border border-border text-sm">
      {versions.map((v) => (
        <li key={v.id} className={cn("flex flex-wrap items-center gap-3 px-4 py-2", v.id === viewingId && "bg-muted/50")}>
          <span className="font-medium">Version {v.version}</span>
          {v.id === currentId && <Badge tone="success">current</Badge>}
          <Badge tone={v.source === "edited" ? "info" : "neutral"}>{v.source === "edited" ? "edited by you" : "generated"}</Badge>
          <span className="text-muted-foreground">{formatDateTime(v.editedAt ?? v.generatedAt)}</span>
          <span className="ml-auto flex gap-2">
            <Button size="sm" variant="ghost" onClick={() => onView(v.id)} disabled={v.id === viewingId}>
              View
            </Button>
            {v.id !== currentId && (
              <Button size="sm" variant="outline" onClick={() => onRestore(v.id)}>
                <RotateCcw className="size-4" /> Restore
              </Button>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

function RegenerateDialog({ open, onClose, projectId, info, edited, unsaved, onStarted }: { open: boolean; onClose: () => void; projectId: number; info: FileInfo; edited: boolean; unsaved: boolean; onStarted: () => Promise<void> }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      {open && (
        <DialogContent title={`Regenerate ${title(info)}`} description="The file is written again from your data. The current text is kept in the version history.">
          <RegenerateBody projectId={projectId} info={info} edited={edited} unsaved={unsaved} onStarted={onStarted} onClose={onClose} />
        </DialogContent>
      )}
    </Dialog>
  );
}

function RegenerateBody({ projectId, info, edited, unsaved, onStarted, onClose }: { projectId: number; info: FileInfo; edited: boolean; unsaved: boolean; onStarted: () => Promise<void>; onClose: () => void }) {
  const est = useApi<GenerationEstimate>(`/api/projects/${projectId}/generate/estimate?kind=${info.kind}&slug=${encodeURIComponent(info.slug)}&overwriteEdited=true`);
  const [starting, setStarting] = useState(false);

  async function start() {
    setStarting(true);
    try {
      await api(`/api/projects/${projectId}/generate/run`, { method: "POST", json: { confirm: true, only: { kind: info.kind, slug: info.slug }, overwriteEdited: true } });
      await onStarted();
    } catch (e) {
      toast.error((e as ClientApiError).message);
    } finally {
      setStarting(false);
    }
  }

  return (
    <div className="space-y-3 text-sm">
      {edited && <Notice tone="warning">You edited this file. The new version becomes current, and your edited text stays in History where you can restore it.</Notice>}
      {unsaved && <Notice tone="danger">You have unsaved changes. They will be discarded; save them first if you want to keep them.</Notice>}
      {est.loading && !est.data ? (
        <p className="text-muted-foreground">Estimating the cost...</p>
      ) : est.error && !est.data ? (
        <Notice tone="warning">{est.error.message}</Notice>
      ) : est.data ? (
        <>
          <p>
            Estimated cost <span className="font-semibold">~{money(est.data.costUsd)}</span> on {info.kind === "skill" ? est.data.strongModel : est.data.bulkModel}. Budget left {money(Math.max(0, est.data.budget.capUsd - est.data.budget.spentUsd))} of {money(est.data.budget.capUsd)}.
          </p>
          {!est.data.budget.withinBudget && <Notice tone="danger">This would exceed the budget cap. Raise it in Settings first.</Notice>}
        </>
      ) : null}
      <div className="flex justify-end gap-2 pt-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={start} disabled={starting || !est.data || !est.data.budget.withinBudget}>
          {starting ? "Starting..." : "Regenerate"}
        </Button>
      </div>
    </div>
  );
}
