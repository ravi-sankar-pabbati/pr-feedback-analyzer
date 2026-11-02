"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useJob, type JobControlAction } from "@/lib/use-job";

// Developer page for exercising the job system (spec 02). The job id lives in the URL,
// so a browser refresh re-attaches to the same running job.
function DemoJobs() {
  const router = useRouter();
  const params = useSearchParams();
  const jobId = params.get("job") ? Number(params.get("job")) : null;
  const { job, logs, connected, error, control } = useJob(jobId);
  const [steps, setSteps] = useState(20);
  const [stepMs, setStepMs] = useState(500);
  const [rateLimit, setRateLimit] = useState(false);

  async function start() {
    const res = await fetch("/api/jobs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "demo",
        payload: { steps, stepMs, ...(rateLimit ? { rateLimitAtStep: Math.floor(steps / 2), rateLimitSeconds: 10 } : {}) },
      }),
    });
    const created = await res.json();
    router.replace(`/dev/jobs?job=${created.id}`);
  }

  const can = (a: JobControlAction) => {
    if (!job) return false;
    return {
      pause: job.status === "running" && job.stopRequested !== "pause" || job.status === "queued",
      resume: job.status === "paused" || (job.status === "running" && job.stopRequested === "pause"),
      cancel: ["queued", "running", "paused"].includes(job.status),
      retry: job.status === "failed" || job.status === "cancelled",
    }[a];
  };

  return (
    <main className="mx-auto max-w-2xl space-y-6 p-8">
      <h1 className="text-2xl font-semibold">Job system test page</h1>

      <section className="flex flex-wrap items-end gap-3 rounded-lg border p-4">
        <label className="text-sm">
          Steps
          <input type="number" className="ml-2 w-20 rounded border px-2 py-1" value={steps} onChange={(e) => setSteps(Number(e.target.value))} />
        </label>
        <label className="text-sm">
          ms/step
          <input type="number" className="ml-2 w-24 rounded border px-2 py-1" value={stepMs} onChange={(e) => setStepMs(Number(e.target.value))} />
        </label>
        <label className="text-sm">
          <input type="checkbox" className="mr-1" checked={rateLimit} onChange={(e) => setRateLimit(e.target.checked)} />
          Simulate rate limit midway (10s)
        </label>
        <button className="rounded bg-black px-3 py-1.5 text-sm text-white" onClick={start}>
          Start demo job
        </button>
      </section>

      {jobId === null && <p className="text-sm text-gray-500">No job selected. Start one above.</p>}
      {error && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{error}</p>}

      {job && (
        <section className="space-y-3 rounded-lg border p-4">
          <div className="flex items-center justify-between">
            <div>
              <div className="font-medium">
                Job #{job.id} · {job.status}
                {job.stopRequested ? ` (${job.stopRequested} requested)` : ""}
              </div>
              <div className="text-xs text-gray-500">
                {connected ? "live" : "reconnecting..."} · {job.progressCurrent}/{job.progressTotal}
                {job.etaSeconds != null ? ` · ETA ${job.etaSeconds}s` : ""}
                {job.failedItems ? ` · ${job.failedItems} skipped` : ""}
              </div>
              {job.status === "paused" && job.pausedUntil && (
                <div className="text-xs text-amber-700">Resuming automatically at {new Date(job.pausedUntil).toLocaleTimeString()}</div>
              )}
              {job.error && <div className="text-xs text-red-700">{job.error}</div>}
            </div>
            <div className="flex gap-2">
              {(["pause", "resume", "cancel", "retry"] as const).map((a) => (
                <button key={a} disabled={!can(a)} onClick={() => control(a)} className="rounded border px-2 py-1 text-sm capitalize disabled:opacity-30">
                  {a}
                </button>
              ))}
            </div>
          </div>
          <div className="h-2 overflow-hidden rounded bg-gray-100">
            <div className="h-full bg-blue-600 transition-all" style={{ width: `${job.percent ?? 0}%` }} />
          </div>
          <pre className="max-h-64 overflow-auto rounded bg-gray-50 p-2 text-xs">
            {logs.map((l) => `${l.at.slice(11, 19)} [${l.level}] ${l.message}`).join("\n")}
          </pre>
        </section>
      )}
    </main>
  );
}

export default function Page() {
  return (
    <Suspense>
      <DemoJobs />
    </Suspense>
  );
}
