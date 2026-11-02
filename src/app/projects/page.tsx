"use client";

import { FolderGit2, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { EmptyState, ErrorState, Loading } from "@/components/state-views";
import { Button } from "@/components/ui/button";
import { Badge, Card } from "@/components/ui/card";
import { Input } from "@/components/ui/form";
import { api, useApi, type ClientApiError } from "@/lib/api";
import { formatDateTime } from "@/lib/utils";
import type { listProjects } from "@/server/projects";

type ProjectRow = ReturnType<typeof listProjects>[number];

const STATUS: Record<string, { label: string; tone: "neutral" | "info" | "success" | "warning" | "danger" }> = {
  queued: { label: "Import queued", tone: "info" },
  running: { label: "Importing", tone: "info" },
  paused: { label: "Import paused", tone: "warning" },
  failed: { label: "Import failed", tone: "danger" },
  cancelled: { label: "Import cancelled", tone: "neutral" },
  done: { label: "Imported", tone: "success" },
};

function AddRepoForm() {
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const project = await api<{ id: number }>("/api/projects", { method: "POST", json: { url } });
      toast.success("Repository added");
      router.push(`/projects/${project.id}/import`);
    } catch (err) {
      setError((err as ClientApiError).message);
      setBusy(false);
    }
  }

  return (
    <Card>
      <form onSubmit={submit} className="space-y-2">
        <label htmlFor="repo-url" className="block text-sm font-medium">
          Public GitHub repository
        </label>
        <div className="flex gap-2">
          <Input
            id="repo-url"
            placeholder="https://github.com/owner/repo"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              setError(null);
            }}
            aria-invalid={!!error}
            aria-describedby={error ? "repo-url-error" : undefined}
            disabled={busy}
          />
          <Button type="submit" disabled={busy || !url.trim()}>
            <Plus className="size-4" /> {busy ? "Checking..." : "Add repository"}
          </Button>
        </div>
        {error && (
          <p id="repo-url-error" className="text-sm text-danger" role="alert">
            {error}
          </p>
        )}
        <p className="text-xs text-muted-foreground">No GitHub account or token needed for public repos.</p>
      </form>
    </Card>
  );
}

export default function ProjectsPage() {
  const { data, error, loading, refresh } = useApi<{ projects: ProjectRow[] }>("/api/projects", { pollMs: 4000 });

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Projects</h1>
      <AddRepoForm />

      {loading && !data ? (
        <Loading />
      ) : error && !data ? (
        <ErrorState error={error} onRetry={refresh} title="Couldn't load projects" />
      ) : data && data.projects.length === 0 ? (
        <EmptyState
          icon={<FolderGit2 className="size-8 text-muted-foreground" />}
          title="No projects yet"
          description="Paste a public GitHub repository URL above to start analyzing its pull request feedback."
        />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {data?.projects.map((p) => {
            const status = p.importStatus ? STATUS[p.importStatus] : null;
            return (
              <li key={p.id}>
                <Link href={`/projects/${p.id}`} className="block rounded-2xl border border-border p-5 transition-colors hover:bg-muted">
                  <div className="flex items-start justify-between gap-2">
                    <div className="font-semibold">
                      {p.owner}/{p.name}
                    </div>
                    {status ? <Badge tone={status.tone}>{status.label}</Badge> : <Badge>Not imported</Badge>}
                  </div>
                  <dl className="mt-3 grid grid-cols-3 gap-2 text-sm">
                    <div>
                      <dt className="text-muted-foreground">PRs</dt>
                      <dd className="font-medium">{p.prCount.toLocaleString()}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">Comments</dt>
                      <dd className="font-medium">{p.commentCount.toLocaleString()}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">Last sync</dt>
                      <dd className="font-medium">{p.lastSyncedAt ? formatDateTime(p.lastSyncedAt) : "never"}</dd>
                    </div>
                  </dl>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
