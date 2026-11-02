"use client";

import { ExternalLink, Undo2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ErrorState, Loading } from "@/components/state-views";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Select } from "@/components/ui/form";
import { api, useApi, type ClientApiError } from "@/lib/api";
import { cn, formatDateTime } from "@/lib/utils";
import type { CommentDetail, ThreadComment } from "@/server/explorer/service";

const SEVERITY_TONE = { low: "neutral", medium: "warning", high: "danger" } as const;

/** Colours a unified diff: additions green, removals red, hunk headers muted. */
function DiffHunk({ hunk, line }: { hunk: string; line: number | null }) {
  const lines = hunk.split("\n");
  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-muted/40 py-1 font-mono text-xs leading-5">
      {lines.map((l, i) => (
        <div
          key={i}
          className={cn(
            "whitespace-pre px-3",
            l.startsWith("+") && "bg-green-100/70 text-green-900",
            l.startsWith("-") && "bg-danger-bg/70 text-danger",
            l.startsWith("@@") && "text-muted-foreground",
            i === lines.length - 1 && "font-semibold",
          )}
        >
          {l || " "}
        </div>
      ))}
      {line ? <div className="px-3 pt-1 text-[11px] text-muted-foreground">Comment is on line {line}.</div> : null}
    </div>
  );
}

function Message({ m, label }: { m: ThreadComment; label: string }) {
  return (
    <div className="rounded-lg border border-border px-3 py-2">
      <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{m.author ?? "unknown"}</span>
        {m.isBot && <Badge tone="info">AI</Badge>}
        <span>{label}</span>
        <span>{formatDateTime(m.createdAt)}</span>
      </div>
      <p className="whitespace-pre-wrap break-words text-sm">{m.body}</p>
    </div>
  );
}

/** Slide-over with the full comment, its code and thread, the model's reasoning, and the category correction control. */
export function CommentDrawer({
  projectId,
  commentId,
  onClose,
  onChanged,
}: {
  projectId: string;
  commentId: number | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  return (
    <Dialog open={commentId !== null} onOpenChange={(o) => !o && onClose()}>
      {commentId !== null && (
        <DialogContent
          title="Comment"
          description="Full context, the model's reasoning, and a way to correct its label."
          className="left-auto right-0 top-0 h-full max-w-xl translate-x-0 translate-y-0 overflow-y-auto rounded-none rounded-l-2xl"
        >
          <DrawerBody projectId={projectId} commentId={commentId} onChanged={onChanged} />
        </DialogContent>
      )}
    </Dialog>
  );
}

function DrawerBody({ projectId, commentId, onChanged }: { projectId: string; commentId: number; onChanged: () => void }) {
  const { data, error, loading, refresh } = useApi<{ comment: CommentDetail; categories: string[] }>(`/api/projects/${projectId}/comments/${commentId}`);
  const [saving, setSaving] = useState(false);

  async function label(category: string | null) {
    setSaving(true);
    try {
      await api(`/api/projects/${projectId}/comments/label`, { method: "POST", json: { commentIds: [commentId], category } });
      toast.success(category ? `Labelled as ${category}` : "Correction removed");
      await refresh();
      onChanged();
    } catch (e) {
      toast.error((e as ClientApiError).message);
    } finally {
      setSaving(false);
    }
  }

  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorState error={error} onRetry={refresh} title="Couldn't load this comment" />;
  if (!data) return null;
  const { comment: c, categories } = data;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <a href={c.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-accent hover:underline">
          PR #{c.prNumber} on GitHub <ExternalLink className="size-3" />
        </a>
        <span className="text-muted-foreground">{c.prTitle}</span>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">{c.author ?? "unknown"}</span>
        <Badge tone={c.isBot ? "info" : "neutral"}>{c.isBot ? "AI / bot" : "Human"}</Badge>
        <span className="text-muted-foreground">{formatDateTime(c.createdAt)}</span>
        {c.path && <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{c.path}</code>}
      </div>

      {c.noiseRule && <p className="text-xs text-warning-fg">The filter step dropped this comment (rule: {c.noiseRule}).</p>}

      {c.parent && <Message m={c.parent} label="replied to" />}
      <div className="rounded-lg bg-muted/50 px-3 py-2">
        <p className="whitespace-pre-wrap break-words text-sm">{c.body || <span className="text-muted-foreground">(no text)</span>}</p>
      </div>
      {c.diffHunk && (
        <div>
          <h3 className="mb-1 text-sm font-semibold">Code</h3>
          <DiffHunk hunk={c.diffHunk} line={c.line} />
        </div>
      )}
      {c.thread.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold">Rest of the thread</h3>
          {c.thread.map((t) => (
            <Message key={t.id} m={t} label="" />
          ))}
        </div>
      )}

      <div className="space-y-3 rounded-xl border border-border p-4">
        <h3 className="text-sm font-semibold">Label</h3>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Badge tone={c.corrected ? "success" : c.category === "Unclear" ? "warning" : "info"}>{c.category ?? "Not classified"}</Badge>
          {c.corrected && <span className="text-xs text-muted-foreground">corrected by you (model said {c.modelCategory ?? "nothing"})</span>}
          {c.severity && <Badge tone={SEVERITY_TONE[c.severity as keyof typeof SEVERITY_TONE]}>{c.severity} severity</Badge>}
          {c.confidence != null && <span className="text-xs text-muted-foreground">{Math.round(c.confidence * 100)}% confident</span>}
        </div>
        {c.summary && <p className="text-sm text-muted-foreground">{c.summary}</p>}
        {c.secondaryCategory && <p className="text-xs text-muted-foreground">Also considered: {c.secondaryCategory}</p>}
        {c.model && (
          <p className="text-xs text-muted-foreground">
            {c.model} · {c.promptVersion}
            {c.isActionable != null ? ` · ${c.isActionable ? "actionable" : "not actionable"}` : ""}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Select
            aria-label="Correct the category"
            className="w-auto max-w-64"
            value={c.corrected ? (c.category ?? "") : ""}
            disabled={saving}
            onChange={(e) => e.target.value && label(e.target.value)}
          >
            <option value="">{c.corrected ? "Change the correction..." : "Correct the category..."}</option>
            {categories.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </Select>
          {c.corrected && (
            <Button variant="outline" size="sm" disabled={saving} onClick={() => label(null)}>
              <Undo2 className="size-4" /> Undo correction
            </Button>
          )}
        </div>
        <p className="text-xs text-muted-foreground">A correction replaces the model&apos;s label on the Dashboard and in every report. It survives re-classification.</p>
      </div>
    </div>
  );
}
