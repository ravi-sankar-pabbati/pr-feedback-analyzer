import type { JobRow } from "./types";

/** Shape of a job as sent to the browser (no payload/checkpoint internals). */
export interface JobView {
  id: number;
  projectId: number | null;
  type: JobRow["type"];
  status: JobRow["status"];
  stopRequested: JobRow["stopRequested"];
  progressCurrent: number;
  progressTotal: number;
  percent: number | null;
  etaSeconds: number | null;
  itemsPerSecond: number | null;
  failedItems: number;
  /** Handler-defined structured status (e.g. per-stage progress for imports). */
  details: Record<string, unknown> | null;
  pausedUntil: string | null;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export function toJobView(j: JobRow): JobView {
  const s = (j.summary ?? {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" ? v : null);
  return {
    id: j.id,
    projectId: j.projectId,
    type: j.type,
    status: j.status,
    stopRequested: j.stopRequested,
    progressCurrent: j.progressCurrent,
    progressTotal: j.progressTotal,
    percent:
      j.progressTotal > 0
        ? Math.min(100, Math.round((j.progressCurrent / j.progressTotal) * 100))
        : j.status === "done"
          ? 100
          : null,
    etaSeconds: j.status === "running" ? num(s.etaSeconds) : null,
    itemsPerSecond: num(s.itemsPerSecond),
    failedItems: num(s.failedItems) ?? 0,
    details: (s.details as Record<string, unknown> | undefined) ?? null,
    pausedUntil: j.pausedUntil,
    error: j.error,
    createdAt: j.createdAt,
    startedAt: j.startedAt,
    finishedAt: j.finishedAt,
  };
}
