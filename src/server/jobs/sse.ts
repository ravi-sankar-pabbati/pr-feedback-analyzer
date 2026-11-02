import { getJob, listJobs, listLogs, tailLogs } from "./repo";
import { toJobView } from "./view";

const encoder = new TextEncoder();

function frame(event: string, data: unknown, id?: number): Uint8Array {
  return encoder.encode(`${id !== undefined ? `id: ${id}\n` : ""}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  "X-Accel-Buffering": "no",
};

/**
 * Stream job state over SSE by polling the jobs table (the worker is a separate process).
 * - `status` events carry the full snapshot, so they are idempotent and carry no id.
 * - `log` events carry the log row id, so a reconnecting EventSource sends Last-Event-ID
 *   and receives only the log lines it missed (or the recent tail on a fresh connection).
 */
export function jobEventStream(request: Request, jobId: number, intervalMs = 500): Response {
  const lastEventId = Number(request.headers.get("last-event-id") ?? NaN);
  let cursor: number | null = Number.isFinite(lastEventId) ? lastEventId : null;
  let timer: NodeJS.Timeout | undefined;
  let lastSnapshot = "";
  let quietMs = 0;

  const stream = new ReadableStream({
    start(controller) {
      const send = (chunk: Uint8Array) => controller.enqueue(chunk);
      const close = () => {
        clearInterval(timer);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };
      const pump = () => {
        try {
          const job = getJob(jobId);
          if (!job) {
            send(frame("job-error", { code: "job_not_found", message: "That job no longer exists." }));
            return close();
          }
          const logs = cursor === null ? tailLogs(jobId, 100) : listLogs(jobId, cursor, 200);
          for (const l of logs) send(frame("log", { id: l.id, level: l.level, message: l.message, at: l.at }, l.id));
          if (logs.length) cursor = logs[logs.length - 1].id;
          else if (cursor === null) cursor = 0;

          const snapshot = JSON.stringify(toJobView(job));
          if (snapshot !== lastSnapshot) {
            lastSnapshot = snapshot;
            send(frame("status", JSON.parse(snapshot)));
            quietMs = 0;
          } else if ((quietMs += intervalMs) >= 15_000) {
            send(encoder.encode(": keep-alive\n\n"));
            quietMs = 0;
          }
        } catch {
          close();
        }
      };
      send(encoder.encode("retry: 2000\n\n"));
      pump();
      timer = setInterval(pump, intervalMs);
      request.signal.addEventListener("abort", close);
    },
    cancel() {
      clearInterval(timer);
    },
  });

  return new Response(stream, { headers: SSE_HEADERS });
}

/** Project-level stream: emits a `jobs` event with the recent jobs whenever any of them changes. */
export function projectJobsStream(request: Request, projectId: number | undefined, intervalMs = 1000): Response {
  let timer: NodeJS.Timeout | undefined;
  let last = "";
  const stream = new ReadableStream({
    start(controller) {
      const close = () => {
        clearInterval(timer);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };
      const pump = () => {
        try {
          const jobs = listJobs({ projectId, limit: 20 }).map(toJobView);
          const snap = JSON.stringify(jobs);
          if (snap !== last) {
            last = snap;
            controller.enqueue(frame("jobs", jobs));
          }
        } catch {
          close();
        }
      };
      controller.enqueue(encoder.encode("retry: 2000\n\n"));
      pump();
      timer = setInterval(pump, intervalMs);
      request.signal.addEventListener("abort", close);
    },
    cancel() {
      clearInterval(timer);
    },
  });
  return new Response(stream, { headers: SSE_HEADERS });
}
