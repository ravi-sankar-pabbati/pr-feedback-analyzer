export type Quality = "exact" | "approximate" | "unavailable";

/** Every reported metric carries how trustworthy it is, so the UI can label it (PRD B8). */
export interface Metric<T> {
  value: T | null;
  quality: Quality;
  reason: string | null;
}

export const exact = <T>(value: T): Metric<T> => ({ value, quality: "exact", reason: null });
export const approximate = <T>(value: T, reason: string): Metric<T> => ({ value, quality: "approximate", reason });
export const unavailable = <T>(reason: string): Metric<T> => ({ value: null, quality: "unavailable", reason });

export interface DurationStats {
  count: number;
  medianHours: number;
  p90Hours: number;
  meanHours: number;
}

/** Linear-interpolated percentile of an ascending-sorted array (p in 0..1). */
export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  return percentile([...values].sort((a, b) => a - b), 0.5);
}

export function durationStats(hours: number[]): DurationStats | null {
  if (!hours.length) return null;
  const sorted = [...hours].sort((a, b) => a - b);
  return {
    count: sorted.length,
    medianHours: percentile(sorted, 0.5),
    p90Hours: percentile(sorted, 0.9),
    meanHours: sorted.reduce((s, v) => s + v, 0) / sorted.length,
  };
}

/** Hours between two ISO timestamps, or null if either is missing/invalid or the result is negative. */
export function hoursBetween(from: string | null, to: string | null): number | null {
  if (!from || !to) return null;
  const a = Date.parse(from);
  const b = Date.parse(to);
  if (Number.isNaN(a) || Number.isNaN(b) || b < a) return null;
  return (b - a) / 3_600_000;
}

export interface HistogramBucket {
  label: string;
  count: number;
}

const HOUR_EDGES: [number, string][] = [
  [1, "<1h"],
  [4, "1-4h"],
  [12, "4-12h"],
  [24, "12-24h"],
  [48, "1-2d"],
  [72, "2-3d"],
  [168, "3-7d"],
  [336, "1-2w"],
  [720, "2-4w"],
  [Infinity, ">4w"],
];

/** Duration histogram with human-friendly buckets. */
export function durationHistogram(hours: number[]): HistogramBucket[] {
  const buckets = HOUR_EDGES.map(([, label]) => ({ label, count: 0 }));
  for (const h of hours) {
    const i = HOUR_EDGES.findIndex(([edge]) => h < edge);
    buckets[i === -1 ? buckets.length - 1 : i].count++;
  }
  return buckets;
}

export const SIZE_BUCKETS = [
  { key: "XS", label: "XS (<10 lines)", max: 10 },
  { key: "S", label: "S (10-99)", max: 100 },
  { key: "M", label: "M (100-499)", max: 500 },
  { key: "L", label: "L (500-999)", max: 1000 },
  { key: "XL", label: "XL (1000+)", max: Infinity },
] as const;

export function sizeBucket(linesChanged: number): (typeof SIZE_BUCKETS)[number] {
  return SIZE_BUCKETS.find((b) => linesChanged < b.max) ?? SIZE_BUCKETS[SIZE_BUCKETS.length - 1];
}
