"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { ErrorState, Loading } from "@/components/state-views";
import { ProjectContext, type ProjectOverview } from "@/components/project-context";
import { useApi } from "@/lib/api";

export default function ProjectLayout({ children }: { children: React.ReactNode }) {
  const { id } = useParams<{ id: string }>();
  // Poll quickly while an import is active so the stepper and status stay current.
  const first = useApi<ProjectOverview>(`/api/projects/${id}`, { pollMs: 3000 });
  const { data, error, loading, refresh } = first;

  if (loading && !data) return <Loading label="Loading project..." />;
  if (error && !data) {
    return (
      <ErrorState
        error={error}
        title={error.code === "project_not_found" ? "Project not found" : "Couldn't load this project"}
        onRetry={error.code === "project_not_found" ? undefined : refresh}
      />
    );
  }
  if (!data) return null;

  return (
    <ProjectContext.Provider value={{ project: data, refresh }}>
      <div className="mb-6 text-sm text-muted-foreground">
        <Link href="/projects" className="hover:underline">
          Projects
        </Link>{" "}
        /{" "}
        <Link href={`/projects/${data.id}`} className="font-medium text-foreground hover:underline">
          {data.owner}/{data.name}
        </Link>
      </div>
      {children}
    </ProjectContext.Provider>
  );
}
