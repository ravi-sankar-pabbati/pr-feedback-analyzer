"use client";

import { flexRender, getCoreRowModel, useReactTable, type ColumnDef, type SortingState } from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown, ExternalLink } from "lucide-react";
import { useState } from "react";
import { Loading } from "@/components/state-views";
import { Badge } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useApi } from "@/lib/api";
import { cn, formatHours } from "@/lib/utils";
import type { PrTableRow } from "@/server/metrics/queries";

const STATE_TONE = { merged: "success", open: "info", closed: "neutral" } as const;

// Column ids double as the server-side sort keys (see PR_SORT_COLUMNS).
const columns: ColumnDef<PrTableRow, unknown>[] = [
  {
    id: "number", accessorFn: (r) => r.number,
    header: "PR",
    cell: ({ row }) => (
      <a href={row.original.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-accent hover:underline">
        #{row.original.number} <ExternalLink className="size-3" />
      </a>
    ),
  },
  { id: "title", accessorFn: (r) => r.title, header: "Title", cell: ({ row }) => <span className="line-clamp-1 max-w-[11.5rem]" title={row.original.title ?? ""}>{row.original.title}</span> },
  { id: "author", accessorFn: (r) => r.author, header: "Author", cell: ({ row }) => row.original.author ?? "-" },
  {
    id: "state", accessorFn: (r) => r.state,
    header: "State",
    cell: ({ row }) => {
      const s = (row.original.state ?? "closed") as keyof typeof STATE_TONE;
      return <Badge tone={STATE_TONE[s] ?? "neutral"}>{s}</Badge>;
    },
  },
  { id: "created", accessorFn: (r) => r.createdAt, header: "Opened", cell: ({ row }) => (row.original.createdAt ? new Date(row.original.createdAt).toLocaleDateString() : "-") },
  { id: "timeToClose", accessorFn: (r) => r.timeToCloseHours, header: "To close", cell: ({ row }) => formatHours(row.original.timeToCloseHours) },
  { id: "timeToFirstReview", accessorFn: (r) => r.timeToFirstReviewHours, header: "First resp.", cell: ({ row }) => formatHours(row.original.timeToFirstReviewHours) },
  { id: "size", accessorFn: (r) => r.sizeLines, header: "Lines", cell: ({ row }) => (row.original.sizeLines === null ? <span className="text-muted-foreground">n/a</span> : row.original.sizeLines.toLocaleString()) },
  { id: "comments", accessorFn: (r) => r.commentCount, header: "Comments", cell: ({ row }) => row.original.commentCount },
];

interface TableData {
  rows: PrTableRow[];
  total: number;
  page: number;
  pageSize: number;
}

/** Server-side sorted and paginated PR table. `query` is the shared filter query string. */
export function PrTable({ projectId, query }: { projectId: string; query: string }) {
  const [sorting, setSorting] = useState<SortingState>([{ id: "created", desc: true }]);
  const [page, setPage] = useState(1);
  const pageSize = 25;
  const sort = sorting[0];
  const url = `/api/projects/${projectId}/prs?${query}&sort=${sort?.id ?? "created"}&dir=${sort?.desc === false ? "asc" : "desc"}&page=${page}&pageSize=${pageSize}`;
  const { data, loading } = useApi<TableData>(url);

  // TanStack Table returns unmemoizable functions; this component does not rely on memoization.
  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data: data?.rows ?? [],
    columns,
    state: { sorting },
    manualSorting: true,
    enableSortingRemoval: false,
    onSortingChange: (updater) => {
      setSorting(updater);
      setPage(1);
    },
    getCoreRowModel: getCoreRowModel(),
  });

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  if (loading && !data) return <Loading />;
  if (data && data.total === 0) return <p className="text-sm text-muted-foreground">No pull requests match these filters.</p>;

  return (
    <div className="space-y-3">
      <div className="overflow-x-auto rounded-xl border border-border">
        <table className="w-full text-left text-sm">
          <thead className="bg-muted text-muted-foreground">
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id}>
                {hg.headers.map((h) => {
                  const dir = h.column.getIsSorted();
                  return (
                    <th key={h.id} className="whitespace-nowrap px-2.5 py-2 font-medium" aria-sort={dir === "asc" ? "ascending" : dir === "desc" ? "descending" : "none"}>
                      <button className="inline-flex items-center gap-1 hover:text-foreground" onClick={h.column.getToggleSortingHandler()}>
                        {flexRender(h.column.columnDef.header, h.getContext())}
                        {dir === "asc" ? <ArrowUp className="size-3" /> : dir === "desc" ? <ArrowDown className="size-3" /> : <ArrowUpDown className="size-3 opacity-40" />}
                      </button>
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody className={cn("divide-y divide-border", loading && "opacity-60")}>
            {table.getRowModel().rows.map((r) => (
              <tr key={r.id} className="hover:bg-muted/50">
                {r.getVisibleCells().map((c) => (
                  <td key={c.id} className="whitespace-nowrap px-2.5 py-2">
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
          {data ? `${((page - 1) * pageSize + 1).toLocaleString()}-${Math.min(page * pageSize, data.total).toLocaleString()} of ${data.total.toLocaleString()} PRs` : ""}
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
    </div>
  );
}
