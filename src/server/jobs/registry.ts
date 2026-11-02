import type { JobHandler, JobType } from "./types";

const handlers = new Map<JobType, JobHandler>();

export function registerJob(type: JobType, handler: JobHandler): void {
  handlers.set(type, handler);
}

export function getHandler(type: JobType): JobHandler | undefined {
  return handlers.get(type);
}

export function clearHandlers(): void {
  handlers.clear();
}
