"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useMemo } from "react";
import { Select } from "@/components/ui/form";
import { RANGES, sinceForRange, type Range } from "@/lib/utils";
import type { FilterOptions } from "@/server/metrics/queries";

const RANGE_VALUES = RANGES.map((r) => r.value);

/** Filter state lives in the URL (?range=&author=&category=&path=&includeBotPrs=), so it survives refresh and can be shared. */
export function useMetricFilters() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();

  const rawRange = params.get("range") as Range | null;
  const range: Range = rawRange && RANGE_VALUES.includes(rawRange) ? rawRange : "12m";
  const author = params.get("author") ?? "";
  const category = params.get("category") ?? "";
  const path = params.get("path") ?? "";
  const includeBotPrs = params.get("includeBotPrs") === "true";

  /** Query string for the metrics API. */
  const apiQuery = useMemo(() => {
    const q = new URLSearchParams();
    const from = sinceForRange(range);
    if (from) q.set("from", from);
    if (author) q.set("author", author);
    if (category) q.set("category", category);
    if (path) q.set("path", path);
    if (includeBotPrs) q.set("includeBotPrs", "true");
    return q.toString();
  }, [range, author, category, path, includeBotPrs]);

  function set(patch: Partial<Record<"range" | "author" | "category" | "path" | "includeBotPrs", string | null>>) {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === "" || v === undefined) next.delete(k);
      else next.set(k, v);
    }
    const qs = next.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }

  const active = Boolean(author || category || path || includeBotPrs || rawRange);
  return { range, author, category, path, includeBotPrs, apiQuery, set, active, reset: () => router.replace(pathname, { scroll: false }) };
}

export type MetricFilterState = ReturnType<typeof useMetricFilters>;

const who = (a: { login: string; isBot: boolean; count: number }) => `${a.login}${a.isBot ? " (bot)" : ""} · ${a.count}`;

/** The four dropdowns from the Dashboard mockup (velocity swaps in PR authors and hides category/path). */
export function FilterBar({ state, options, mode }: { state: MetricFilterState; options: FilterOptions | null; mode: "dashboard" | "velocity" }) {
  const authors = (mode === "dashboard" ? options?.authors : options?.prAuthors) ?? [];
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select aria-label="Date range" className="w-auto" value={state.range} onChange={(e) => state.set({ range: e.target.value === "12m" ? null : e.target.value })}>
        {RANGES.map((r) => (
          <option key={r.value} value={r.value}>
            {r.label}
          </option>
        ))}
      </Select>
      <Select aria-label={mode === "dashboard" ? "Comment author" : "PR author"} className="w-auto max-w-56" value={state.author} onChange={(e) => state.set({ author: e.target.value })}>
        <option value="">{mode === "dashboard" ? "All authors" : "All PR authors"}</option>
        {authors.map((a) => (
          <option key={a.login} value={a.login}>
            {who(a)}
          </option>
        ))}
      </Select>
      {mode === "dashboard" && (
        <>
          <Select
            aria-label="Category"
            className="w-auto"
            value={state.category}
            onChange={(e) => state.set({ category: e.target.value })}
            disabled={!options?.categories.length}
            title={options?.categories.length ? undefined : "Categories appear after comments are classified"}
          >
            <option value="">All categories</option>
            {options?.categories.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
          <Select aria-label="Path" className="w-auto max-w-56" value={state.path} onChange={(e) => state.set({ path: e.target.value })}>
            <option value="">All paths</option>
            {options?.areas.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </Select>
        </>
      )}
      {mode === "velocity" && (
        <label className="flex items-center gap-2 px-1 text-sm">
          <input type="checkbox" className="size-4 accent-black" checked={state.includeBotPrs} onChange={(e) => state.set({ includeBotPrs: e.target.checked ? "true" : null })} />
          Include bot-authored PRs
        </label>
      )}
      {state.active && (
        <button className="px-2 text-sm text-muted-foreground underline" onClick={state.reset}>
          Reset
        </button>
      )}
    </div>
  );
}
