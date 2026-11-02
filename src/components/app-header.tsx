"use client";

import { GitPullRequestArrow, Settings } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

/** Top navigation, matching the mockups: logo, Projects / Dashboard / Explorer / Artifacts, settings gear. */
export function AppHeader() {
  const pathname = usePathname();
  const projectId = pathname.match(/^\/projects\/(\d+)/)?.[1];
  const items = [
    { href: "/projects", label: "Projects", active: pathname === "/projects" || (!!projectId && /^\/projects\/\d+(\/import)?$/.test(pathname)) },
    ...(projectId
      ? ["dashboard", "velocity", "explorer", "artifacts", "validation"].map((slug) => ({
          href: `/projects/${projectId}/${slug}`,
          label: slug[0].toUpperCase() + slug.slice(1),
          active: pathname.startsWith(`/projects/${projectId}/${slug}`),
        }))
      : []),
  ];

  return (
    <header className="border-b border-border">
      <div className="mx-auto flex h-14 max-w-5xl items-center gap-6 px-6">
        <Link href="/projects" className="flex items-center gap-2 font-semibold">
          <GitPullRequestArrow className="size-5" /> PR Feedback Analyzer
        </Link>
        <nav className="flex flex-1 items-center gap-1 text-sm">
          {items.map((item) => (
            <Link
              key={item.label}
              href={item.href}
              className={cn("rounded-lg px-3 py-1.5 transition-colors hover:bg-muted", item.active ? "font-medium text-foreground" : "text-muted-foreground")}
            >
              {item.label}
            </Link>
          ))}
        </nav>
        <Link
          href="/settings"
          aria-label="Settings"
          className={cn("rounded-lg p-2 hover:bg-muted", pathname === "/settings" ? "text-foreground" : "text-muted-foreground")}
        >
          <Settings className="size-5" />
        </Link>
      </div>
    </header>
  );
}
