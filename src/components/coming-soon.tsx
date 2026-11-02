import { Hammer } from "lucide-react";
import { EmptyState } from "@/components/state-views";

export function ComingSoon({ title, spec, children }: { title: string; spec: string; children?: React.ReactNode }) {
  return (
    <EmptyState
      icon={<Hammer className="size-8 text-muted-foreground" />}
      title={`${title} is coming soon`}
      description={
        <>
          {children} Planned in <code className="rounded bg-muted px-1.5 py-0.5 text-xs">specs/{spec}</code>.
        </>
      }
    />
  );
}
