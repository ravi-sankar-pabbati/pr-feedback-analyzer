"use client";

import { createContext, useContext } from "react";
import type { getProjectOverview } from "@/server/projects";

export type ProjectOverview = ReturnType<typeof getProjectOverview>;

interface Ctx {
  project: ProjectOverview;
  refresh: () => Promise<void>;
}

export const ProjectContext = createContext<Ctx | null>(null);

export function useProject(): Ctx {
  const ctx = useContext(ProjectContext);
  if (!ctx) throw new Error("useProject must be used inside a project layout");
  return ctx;
}
