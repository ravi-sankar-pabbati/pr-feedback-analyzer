export type StepKey = "import" | "filter" | "taxonomy" | "classify" | "cluster" | "generate";

/**
 * locked       - a prerequisite step isn't finished
 * coming-soon  - prerequisites are met but the step isn't built yet (replaced as later specs land)
 */
export type StepStatus = "ready" | "running" | "paused" | "failed" | "done" | "locked" | "coming-soon";

export interface PipelineStep {
  key: StepKey;
  label: string;
  status: StepStatus;
  detail: string | null;
}

export interface JobSummary {
  status: "queued" | "running" | "paused" | "failed" | "done" | "cancelled";
  error: string | null;
}
/** @deprecated alias kept for older call sites */
export type ExtractJobSummary = JobSummary;

export const STEP_ORDER: { key: StepKey; label: string }[] = [
  { key: "import", label: "Import" },
  { key: "filter", label: "Filter" },
  { key: "taxonomy", label: "Taxonomy" },
  { key: "classify", label: "Classify" },
  { key: "cluster", label: "Cluster" },
  { key: "generate", label: "Generate" },
];

function jobStatus(job: JobSummary | null | undefined): StepStatus | null {
  if (job?.status === "queued" || job?.status === "running") return "running";
  if (job?.status === "paused") return "paused";
  if (job?.status === "failed") return "failed";
  return null;
}

/** Derive step statuses from stored data; nothing is persisted, so it can never drift. */
export function computePipeline(input: {
  prCount: number;
  extractJob: JobSummary | null;
  filterJob?: JobSummary | null;
  /** Comment totals: `filtered` have been through the filter step. */
  filterStats?: { total: number; filtered: number };
  taxonomyJob?: JobSummary | null;
  /** Proposed (non-reserved) categories and whether the user locked them. */
  taxonomyState?: { categories: number; locked: boolean };
  classifyJob?: JobSummary | null;
  /** Comments kept by the filter, and how many carry a label from the current taxonomy/model/prompt. */
  classifyState?: { eligible: number; current: number };
  clusterJob?: JobSummary | null;
  /** Groups found by the last run, and whether labels changed since. */
  clusterState?: { clusters: number; stale: boolean };
  generateJob?: JobSummary | null;
  /** Files generated so far (skills, checklist, report). */
  generateState?: { files: number };
}): PipelineStep[] {
  const { prCount, extractJob: job } = input;

  // ---- Import
  let importStatus: StepStatus = "ready";
  let importDetail: string | null = null;
  const running = jobStatus(job);
  if (running) {
    importStatus = running;
    if (running === "failed") importDetail = job?.error ?? null;
  } else if (job?.status === "cancelled") {
    importDetail = prCount > 0 ? `Cancelled; ${prCount} PRs imported so far` : "Cancelled";
  } else if (job?.status === "done" || prCount > 0) {
    importStatus = prCount > 0 ? "done" : "ready";
  }
  if (job?.status === "done" && prCount === 0) importDetail = "No pull requests matched the filters";
  const importDone = importStatus === "done";

  // ---- Filter
  const stats = input.filterStats ?? { total: 0, filtered: 0 };
  let filterStatus: StepStatus = importDone ? "ready" : "locked";
  let filterDetail: string | null = null;
  const filterRunning = jobStatus(input.filterJob);
  if (importDone) {
    if (filterRunning) {
      filterStatus = filterRunning;
      if (filterRunning === "failed") filterDetail = input.filterJob?.error ?? null;
    } else if (stats.filtered > 0 && stats.filtered >= stats.total) {
      filterStatus = "done";
    } else if (stats.filtered > 0) {
      filterDetail = `${stats.total - stats.filtered} new comments to filter`;
    }
  }
  const filterDone = filterStatus === "done";

  // ---- Taxonomy
  const tax = input.taxonomyState ?? { categories: 0, locked: false };
  let taxStatus: StepStatus = filterDone ? "ready" : "locked";
  let taxDetail: string | null = null;
  const taxRunning = jobStatus(input.taxonomyJob);
  if (filterDone) {
    if (taxRunning) {
      taxStatus = taxRunning;
      if (taxRunning === "failed") taxDetail = input.taxonomyJob?.error ?? null;
    } else if (tax.locked) {
      taxStatus = "done";
    } else if (tax.categories > 0) {
      taxDetail = `${tax.categories} categories proposed; review them and lock the taxonomy`;
    }
  }
  const taxDone = taxStatus === "done";

  // ---- Classify
  const cls = input.classifyState ?? { eligible: 0, current: 0 };
  let clsStatus: StepStatus = taxDone ? "ready" : "locked";
  let clsDetail: string | null = null;
  const clsRunning = jobStatus(input.classifyJob);
  if (taxDone) {
    if (clsRunning) {
      clsStatus = clsRunning;
      if (clsRunning === "failed") clsDetail = input.classifyJob?.error ?? null;
    } else if (cls.eligible > 0 && cls.current >= cls.eligible) {
      clsStatus = "done";
    } else if (cls.current > 0) {
      clsDetail = `${cls.eligible - cls.current} comments still need a label`;
    }
  }
  const clsDone = clsStatus === "done";

  // ---- Cluster
  const cl = input.clusterState ?? { clusters: 0, stale: true };
  let clStatus: StepStatus = clsDone ? "ready" : "locked";
  let clDetail: string | null = null;
  const clRunning = jobStatus(input.clusterJob);
  if (clsDone) {
    if (clRunning) {
      clStatus = clRunning;
      if (clRunning === "failed") clDetail = input.clusterJob?.error ?? null;
    } else if ((input.clusterJob?.status === "done" || cl.clusters > 0) && !cl.stale) {
      clStatus = "done";
    } else if (input.clusterJob?.status === "done" || cl.clusters > 0) {
      clDetail = "Labels changed since the last grouping; run it again";
    }
  }
  const clDone = clStatus === "done";

  // ---- Generate
  const gen = input.generateState ?? { files: 0 };
  let genStatus: StepStatus = clDone ? "ready" : "locked";
  let genDetail: string | null = null;
  const genRunning = jobStatus(input.generateJob);
  if (clDone) {
    if (genRunning) {
      genStatus = genRunning;
      if (genRunning === "failed") genDetail = input.generateJob?.error ?? null;
    } else if (gen.files > 0) {
      genStatus = "done";
    }
  }

  const steps: PipelineStep[] = [
    { key: "import", label: "Import", status: importStatus, detail: importDetail },
    { key: "filter", label: "Filter", status: filterStatus, detail: filterDetail },
    { key: "taxonomy", label: "Taxonomy", status: taxStatus, detail: taxDetail },
    { key: "classify", label: "Classify", status: clsStatus, detail: clsDetail },
    { key: "cluster", label: "Cluster", status: clStatus, detail: clDetail },
  ];
  steps.push({ key: "generate", label: "Generate", status: genStatus, detail: genDetail });
  return steps;
}
