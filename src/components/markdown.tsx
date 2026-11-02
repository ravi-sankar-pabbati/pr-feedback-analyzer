"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** Renders generated Markdown (headings, lists, tables, code, quotes) with the app's styling. Raw HTML is not rendered. */
export function Markdown({ children }: { children: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        h1: (p) => <h1 className="mb-3 mt-1 text-2xl font-semibold" {...p} />,
        h2: (p) => <h2 className="mb-2 mt-6 border-b border-border pb-1 text-lg font-semibold" {...p} />,
        h3: (p) => <h3 className="mb-1 mt-4 font-semibold" {...p} />,
        p: (p) => <p className="my-2 leading-6" {...p} />,
        ul: (p) => <ul className="my-2 list-disc space-y-1 pl-6" {...p} />,
        ol: (p) => <ol className="my-2 list-decimal space-y-2 pl-6" {...p} />,
        blockquote: (p) => <blockquote className="my-2 border-l-4 border-border pl-4 text-muted-foreground" {...p} />,
        a: (p) => <a className="text-accent underline" target="_blank" rel="noreferrer" {...p} />,
        hr: () => <hr className="my-4 border-border" />,
        table: (p) => (
          <div className="my-3 overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-left text-sm" {...p} />
          </div>
        ),
        thead: (p) => <thead className="bg-muted text-muted-foreground" {...p} />,
        th: (p) => <th className="px-3 py-2 font-medium" {...p} />,
        td: (p) => <td className="border-t border-border px-3 py-2" {...p} />,
        pre: (p) => <pre className="my-3 overflow-x-auto rounded-lg bg-muted p-3 font-mono text-xs leading-5" {...p} />,
        code: ({ className, children: c, ...p }) =>
          className ? (
            <code className={className} {...p}>
              {c}
            </code>
          ) : (
            <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]" {...p}>
              {c}
            </code>
          ),
        input: (p) => <input className="mr-2 align-middle" {...p} disabled />,
      }}
    >
      {children}
    </ReactMarkdown>
  );
}
