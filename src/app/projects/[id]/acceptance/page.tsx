"use client";

import { Download } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useProject } from "@/components/project-context";
import { ErrorState, Loading } from "@/components/state-views";
import { Button } from "@/components/ui/button";
import { Badge, Card, Stat } from "@/components/ui/card";
import { Select, Textarea } from "@/components/ui/form";
import { api, useApi, type ClientApiError } from "@/lib/api";
import type { Criterion, CriterionStatus } from "@/server/validation/acceptance";

interface Report {
  criteria: Criterion[];
  summary: { pass: number; fail: number; pending: number; total: number };
}

const TONE = { pass: "success", fail: "danger", pending: "neutral" } as const;
const LABEL = { pass: "Pass", fail: "Fail", pending: "Not decided" } as const;

export default function AcceptancePage() {
  const { project } = useProject();
  const { data, error, loading, refresh } = useApi<Report>(`/api/projects/${project.id}/acceptance`);
  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorState error={error} onRetry={refresh} title="Couldn't load the acceptance results" />;
  if (!data) return null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Acceptance checklist</h1>
          <p className="max-w-3xl text-sm text-muted-foreground">
            The ten success criteria from the product requirements. Where the app can measure something it does; the rest needs your verdict and a note. Measurements come from the validation samples and your data.
          </p>
        </div>
        <a href={`/api/projects/${project.id}/acceptance/export`}>
          <Button variant="outline" size="sm">
            <Download className="size-4" /> Download ACCEPTANCE.md
          </Button>
        </a>
      </div>
      <div className="grid grid-cols-3 gap-3">
        <Stat label="Pass" value={data.summary.pass} />
        <Stat label="Fail" value={data.summary.fail} />
        <Stat label="Not decided" value={data.summary.pending} />
      </div>
      <div className="space-y-3">
        {data.criteria.map((c) => (
          <Row key={`${c.id}-${c.status}-${c.note}`} projectId={project.id} c={c} onSaved={refresh} />
        ))}
      </div>
    </div>
  );
}

function Row({ projectId, c, onSaved }: { projectId: number; c: Criterion; onSaved: () => Promise<void> }) {
  const saved: CriterionStatus = c.recordedBy === "person" ? c.status : "pending";
  const [status, setStatus] = useState<CriterionStatus>(saved);
  const [note, setNote] = useState(c.note);
  const [saving, setSaving] = useState(false);
  const changed = saved !== status || c.note !== note;

  async function save() {
    setSaving(true);
    try {
      await api(`/api/projects/${projectId}/acceptance`, { method: "POST", json: { id: c.id, status, note } });
      toast.success(`Criterion ${c.id} saved`);
      await onSaved();
    } catch (e) {
      toast.error((e as ClientApiError).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 max-w-3xl">
          <div className="text-xs text-muted-foreground">
            Criterion {c.id} · target: {c.target}
          </div>
          <h2 className="font-medium">{c.title}</h2>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={TONE[c.status]}>{LABEL[c.status]}</Badge>
          {c.recordedBy === "person" && <span className="text-xs text-muted-foreground">your verdict</span>}
        </div>
      </div>
      <p className="text-sm text-muted-foreground">
        <span className="font-medium text-foreground">Measured: </span>
        {c.measured}
      </p>
      <div className="flex flex-wrap items-start gap-3">
        <Select aria-label={`Your verdict for criterion ${c.id}`} className="w-auto" value={status} onChange={(e) => setStatus(e.target.value as CriterionStatus)}>
          <option value="pending">{c.needsPerson ? "Not decided" : "Use the measured result"}</option>
          <option value="pass">I say: pass</option>
          <option value="fail">I say: fail</option>
        </Select>
        <Textarea aria-label={`Note for criterion ${c.id}`} className="min-h-10 flex-1 font-sans text-sm" rows={2} placeholder="Note (who checked, when, what you saw)" value={note} onChange={(e) => setNote(e.target.value)} />
        <Button size="sm" disabled={!changed || saving} onClick={save}>
          {saving ? "Saving..." : "Save"}
        </Button>
      </div>
    </Card>
  );
}
