"use client";

import { useCallback, useEffect, useState } from "react";
import type { JobView } from "@/server/jobs/view";

export interface JobLogLine {
  id: number;
  level: "info" | "warn" | "error";
  message: string;
  at: string;
}

export type JobControlAction = "pause" | "resume" | "cancel" | "retry";

/** Subscribe to a job's live state. EventSource reconnects automatically and resumes logs via Last-Event-ID. */
export function useJob(jobId: number | null) {
  const [job, setJob] = useState<JobView | null>(null);
  const [logs, setLogs] = useState<JobLogLine[]>([]);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (jobId === null) return;
    const es = new EventSource(`/api/jobs/${jobId}/events`);
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.addEventListener("status", (e) => setJob(JSON.parse((e as MessageEvent).data)));
    es.addEventListener("log", (e) => {
      const line = JSON.parse((e as MessageEvent).data) as JobLogLine;
      setLogs((prev) => (prev.some((p) => p.id === line.id) ? prev : [...prev, line].slice(-500)));
    });
    es.addEventListener("job-error", (e) => setError(JSON.parse((e as MessageEvent).data).message));
    return () => {
      es.close();
      setJob(null);
      setLogs([]);
      setConnected(false);
      setError(null);
    };
  }, [jobId]);

  const control = useCallback(
    async (action: JobControlAction) => {
      if (jobId === null) return;
      const res = await fetch(`/api/jobs/${jobId}/control`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (!res.ok) setError((await res.json()).error?.message ?? "Request failed");
      else setError(null);
    },
    [jobId],
  );

  return { job, logs, connected, error, control };
}
