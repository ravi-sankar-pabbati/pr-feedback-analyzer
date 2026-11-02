"use client";

import { flexRender, getCoreRowModel, useReactTable, type ColumnDef, type SortingState } from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown, Search } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { CommentDrawer } from "@/components/comment-drawer";
import { EmptyState, ErrorState, Loading } from "@/components/state-views";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/form";
import { api, useApi, type ClientApiError } from "@/lib/api";
import { cn, RANGES, sinceForRange, type Range } from "@/lib/utils";
import { useProject } from "@/components/project-context";
import type { CorrectionStats, ExplorerRow } from "@/server/explorer/service";

interface ListData {
  rows: ExplorerRow[];
  total: number;
  page: number;
  pageSize: number;
  categories: string[];
  corrections: CorrectionStats;
}

const SEVERITY_TONE = { low: "neutral", medium: "warning", high: "danger" } as const;
const CONFIDENCE: Record<string, { label: string; min?: number; max?: number }> = {
  "": { label: "Any confidence" },
  low: { label: "Low (under 60%)", max: 0.599 },
  mid: { label: "Medium (60-85%)", min: 0.6, max: 0.85 },
  high: { label: "High (over 85%)", min: 0.851 },
};

interface Filters {
  q: string;
  range: Range;
  category: string;
  authorType: string;
  severity: string;
  confidence: string;
  path: string;
  unclearOnly: boolean;
  correctedOnly: boolean;
  cluster: string;
}
const NO_FILTERS: Filters = { q: "", range: "all", category: "", authorType: "", severity: "", confidence: "", path: "", unclearOnly: false, correctedOnly: false, cluster: "" };

function toQuery(f: Filters): string {
  const q = new URLSearchParams();
  if (f.q.trim()) q.set("q", f.q.trim());
  const from = sinceForRange(f.range);
  if (from) q.set("from", from);
  if (f.category) q.set("category", f.category);
  if (f.authorType) q.set("authorType", f.authorType);
  if (f.severity) q.set("severity", f.severity);
  const c = CONFIDENCE[f.confidence];
  if (c?.min !== undefined) q.set("minConfidence", String(c.min));
  if (c?.max !== undefined) q.set("maxConfidence", String(c.max));
  if (f.path.trim()) q.set("path", f.path.trim());
  if (f.unclearOnly) q.set("unclearOnly", "true");
  if (f.correctedOnly) q.set("correctedOnly", "true");
  if (f.cluster) q.set("cluster", f.cluster);
  return q.toString();
}

/** Value that follows `value` after it has stopped changing for `ms`, so typing doesn't fire a request per keystroke. */
function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export default function ExplorerPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Explorer />
    </Suspense>
  );
}

function Explorer() {
  const { project } = useProject();
  const fromUrl = useSearchParams().get("cluster") ?? "";
  const pid = String(project.id);
  const classified = project.pipeline.find((s) => s.key === "classify")?.status;

  const [f, setF] = useState<Filters>({ ...NO_FILTERS, cluster: /^\d+$/.test(fromUrl) ? fromUrl : "" });
  const [sorting, setSorting] = useState<SortingState>([{ id: "date", desc: true }]);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [open, setOpen] = useState<number | null>(null);
  const [bulk, setBulk] = useState("");

  const dq = useDebounced(f, 300);
  const sort = sorting[0];
  const url = `/api/projects/${pid}/comments?${toQuery(dq)}&sort=${sort?.id ?? "date"}&dir=${sort?.desc === false ? "asc" : "desc"}&page=${page}&pageSize=25`;
  const { data, error, loading, refresh } = useApi<ListData>(url);

  function change(patch: Partial<Filters>) {
    setF((cur) => ({ ...cur, ...patch }));
    setPage(1);
    setSelected(new Set());
  }

  async function applyBulk(category: string | null) {
    try {
      const r = await api<{ changed: number }>(`/api/projects/${pid}/comments/label`, { method: "POST", json: { commentIds: [...selected], category } });
      toast.success(category ? `Relabelled ${r.changed} comments as ${category}` : `Removed ${r.changed} corrections`);
      setSelected(new Set());
      setBulk("");
      await refresh();
    } catch (e) {
      toast.error((e as ClientApiError).message);
    }
  }

  const columns = useMemo<ColumnDef<ExplorerRow, unknown>[]>(
    () => [
      { id: "pr", accessorFn: (r) => r.prNumber, header: "PR", cell: ({ row }) => <span className="font-medium">#{row.original.prNumber}</span> },
      {
        id: "author",
        accessorFn: (r) => r.author,
        header: "Author",
        cell: ({ row }) => (
          <span className="inline-flex items-center gap-1.5">
            <span className="max-w-20 truncate" title={row.original.author ?? ""}>
              {row.original.author ?? "-"}
            </span>
            {row.original.isBot && <Badge tone="info">AI</Badge>}
          </span>
        ),
      },
      { id: "date", accessorFn: (r) => r.createdAt, header: "Date", cell: ({ row }) => (row.original.createdAt ? new Date(row.original.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "-") },
      { id: "path", accessorFn: (r) => r.path, header: "Path", cell: ({ row }) => <span className="block max-w-20 truncate text-muted-foreground" title={row.original.path ?? ""}>{row.original.path ?? "conversation"}</span> },
      {
        id: "category",
        accessorFn: (r) => r.category,
        header: "Category",
        cell: ({ row }) => {
          const r = row.original;
          return (
            <span className="inline-flex items-center gap-1.5">
              <Badge tone={r.corrected ? "success" : r.category === "Unclear" ? "warning" : "neutral"}>{r.category ?? "not classified"}</Badge>
              {r.corrected && <span className="text-xs text-muted-foreground">edited</span>}
            </span>
          );
        },
      },
      {
        id: "severity",
        accessorFn: (r) => r.severity,
        header: "Severity",
        cell: ({ row }) => (row.original.severity ? <Badge tone={SEVERITY_TONE[row.original.severity as keyof typeof SEVERITY_TONE]}>{row.original.severity}</Badge> : "-"),
      },
      { id: "confidence", accessorFn: (r) => r.confidence, header: "Conf.", cell: ({ row }) => (row.original.confidence == null ? "-" : `${Math.round(row.original.confidence * 100)}%`) },
      { id: "snippet", header: "Comment", enableSorting: false, cell: ({ row }) => <span className="line-clamp-3 min-w-48 whitespace-normal">{row.original.snippet}</span> },
    ],
    [],
  );

  // TanStack Table returns unmemoizable functions; this component does not rely on memoization.
  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data: data?.rows ?? [],
    columns,
    state: { sorting },
    manualSorting: true,
    enableSortingRemoval: false,
    onSortingChange: (u) => {
      setSorting(u);
      setPage(1);
    },
    getCoreRowModel: getCoreRowModel(),
  });

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const anyFilter = JSON.stringify(f) !== JSON.stringify(NO_FILTERS);
  const pageIds = data?.rows.map((r) => r.id) ?? [];
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.has(id));

  function toggle(id: number) {
    setSelected((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Comment explorer</h1>
          <p className="text-sm text-muted-foreground">Search every kept comment, check the model&apos;s label against the code, and correct it where it is wrong.</p>
        </div>
        {data && (
          <p className="text-sm text-muted-foreground" data-testid="corrections-count">
            {data.corrections.corrected.toLocaleString()} corrected by you
            {data.corrections.corrected > 0 ? ` (${data.corrections.changedFromModel.toLocaleString()} changed the model's label)` : ""}
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input aria-label="Search comments" className="w-64 pl-9" placeholder="Search comment text" value={f.q} onChange={(e) => change({ q: e.target.value })} />
        </div>
        <Select aria-label="Date range" className="w-auto" value={f.range} onChange={(e) => change({ range: e.target.value as Range })}>
          {RANGES.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </Select>
        <Select aria-label="Category" className="w-auto max-w-56" value={f.category} onChange={(e) => change({ category: e.target.value })}>
          <option value="">All categories</option>
          {data?.categories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </Select>
        <Select aria-label="Author type" className="w-auto" value={f.authorType} onChange={(e) => change({ authorType: e.target.value })}>
          <option value="">Humans and AI</option>
          <option value="human">Humans only</option>
          <option value="bot">AI / bots only</option>
        </Select>
        <Select aria-label="Severity" className="w-auto" value={f.severity} onChange={(e) => change({ severity: e.target.value })}>
          <option value="">Any severity</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
        </Select>
        <Select aria-label="Confidence" className="w-auto" value={f.confidence} onChange={(e) => change({ confidence: e.target.value })}>
          {Object.entries(CONFIDENCE).map(([k, v]) => (
            <option key={k} value={k}>
              {v.label}
            </option>
          ))}
        </Select>
        <Input aria-label="Path starts with" className="w-44" placeholder="Path starts with..." value={f.path} onChange={(e) => change({ path: e.target.value })} />
        <label className="flex items-center gap-2 px-1 text-sm">
          <input type="checkbox" className="size-4 accent-black" checked={f.unclearOnly} onChange={(e) => change({ unclearOnly: e.target.checked })} />
          Unclear only
        </label>
        <label className="flex items-center gap-2 px-1 text-sm">
          <input type="checkbox" className="size-4 accent-black" checked={f.correctedOnly} onChange={(e) => change({ correctedOnly: e.target.checked })} />
          Corrected only
        </label>
        {anyFilter && (
          <button
            className="px-2 text-sm text-muted-foreground underline"
            onClick={() => {
              setF(NO_FILTERS);
              setPage(1);
              setSelected(new Set());
            }}
          >
            Reset
          </button>
        )}
      </div>

      {f.cluster && (
        <div className="flex items-center gap-2 rounded-xl bg-accent-soft px-4 py-2 text-sm">
          <span>Showing the comments in one repeated-mistake group.</span>
          <button className="font-medium underline" onClick={() => change({ cluster: "" })}>
            Show all comments
          </button>
        </div>
      )}

      {selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl bg-accent-soft px-4 py-2 text-sm">
          <span className="font-medium">{selected.size} selected</span>
          <Select aria-label="Relabel selected comments" className="h-8 w-auto max-w-56" value={bulk} onChange={(e) => setBulk(e.target.value)}>
            <option value="">Relabel as...</option>
            {data?.categories.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
          <Button size="sm" disabled={!bulk} onClick={() => applyBulk(bulk)}>
            Apply
          </Button>
          <Button size="sm" variant="outline" onClick={() => applyBulk(null)}>
            Remove corrections
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            Clear selection
          </Button>
        </div>
      )}

      {loading && !data ? (
        <Loading />
      ) : error && !data ? (
        <ErrorState error={error} onRetry={refresh} title="Couldn't load comments" />
      ) : data && data.total === 0 ? (
        anyFilter ? (
          <EmptyState title="Nothing matches these filters" description="Try fewer filters or a different search." />
        ) : (
          <EmptyState title="No comments yet" description={classified === "locked" ? "Import and filter comments first." : "Comments appear here after the import and filter steps."} />
        )
      ) : data ? (
        <>
          {classified !== "done" && <p className="text-xs text-muted-foreground">Comments are not classified yet, so Category, Severity and Confidence are empty. Search and filtering by author or path still work.</p>}
          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="w-full text-left text-sm">
              <thead className="bg-muted text-muted-foreground">
                {table.getHeaderGroups().map((hg) => (
                  <tr key={hg.id}>
                    <th className="w-8 px-2.5 py-2">
                      <input
                        type="checkbox"
                        aria-label="Select all on this page"
                        className="size-4 accent-black"
                        checked={allOnPage}
                        onChange={() => setSelected((cur) => (allOnPage ? new Set([...cur].filter((id) => !pageIds.includes(id))) : new Set([...cur, ...pageIds])))}
                      />
                    </th>
                    {hg.headers.map((h) => {
                      const dir = h.column.getIsSorted();
                      const sortable = h.column.getCanSort();
                      return (
                        <th key={h.id} className="whitespace-nowrap px-2.5 py-2 font-medium" aria-sort={dir === "asc" ? "ascending" : dir === "desc" ? "descending" : "none"}>
                          {sortable ? (
                            <button className="inline-flex items-center gap-1 hover:text-foreground" onClick={h.column.getToggleSortingHandler()}>
                              {flexRender(h.column.columnDef.header, h.getContext())}
                              {dir === "asc" ? <ArrowUp className="size-3" /> : dir === "desc" ? <ArrowDown className="size-3" /> : <ArrowUpDown className="size-3 opacity-40" />}
                            </button>
                          ) : (
                            flexRender(h.column.columnDef.header, h.getContext())
                          )}
                        </th>
                      );
                    })}
                  </tr>
                ))}
              </thead>
              <tbody className={cn("divide-y divide-border", loading && "opacity-60")}>
                {table.getRowModel().rows.map((r) => (
                  <tr key={r.id} className="cursor-pointer hover:bg-muted/50" onClick={() => setOpen(r.original.id)}>
                    <td className="px-2.5 py-2 align-top" onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" aria-label={`Select comment ${r.original.id}`} className="size-4 accent-black" checked={selected.has(r.original.id)} onChange={() => toggle(r.original.id)} />
                    </td>
                    {r.getVisibleCells().map((c) => (
                      <td key={c.id} className="whitespace-nowrap px-2.5 py-2 align-top">
                        {flexRender(c.column.columnDef.cell, c.getContext())}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between text-sm text-muted-foreground">
            <span>
              {((page - 1) * data.pageSize + 1).toLocaleString()}-{Math.min(page * data.pageSize, data.total).toLocaleString()} of {data.total.toLocaleString()} comments
            </span>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                Previous
              </Button>
              <span>
                Page {page} of {pages}
              </span>
              <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>
                Next
              </Button>
            </div>
          </div>
        </>
      ) : null}

      <CommentDrawer projectId={pid} commentId={open} onClose={() => setOpen(null)} onChanged={refresh} />
    </div>
  );
}
