import { z } from "zod";

// Lenient schemas: only the fields we use are required; everything else is ignored.
const user = z.object({ login: z.string(), type: z.string() }).nullable();

export const prListItem = z.object({
  id: z.number(),
  number: z.number(),
  title: z.string().nullable().optional(),
  user,
  state: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  merged_at: z.string().nullable(),
  closed_at: z.string().nullable(),
  base: z.object({ ref: z.string() }),
  labels: z.array(z.object({ name: z.string() })).default([]),
});
export type PrListItem = z.infer<typeof prListItem>;

export const reviewCommentItem = z.object({
  id: z.number(),
  pull_request_url: z.string(),
  user,
  body: z.string().nullable().optional(),
  created_at: z.string(),
  updated_at: z.string(),
  path: z.string().nullable().optional(),
  line: z.number().nullable().optional(),
  original_line: z.number().nullable().optional(),
  diff_hunk: z.string().nullable().optional(),
  in_reply_to_id: z.number().nullable().optional(),
  html_url: z.string().nullable().optional(),
});
export type ReviewCommentItem = z.infer<typeof reviewCommentItem>;

export const issueCommentItem = z.object({
  id: z.number(),
  issue_url: z.string(),
  user,
  body: z.string().nullable().optional(),
  created_at: z.string(),
  updated_at: z.string(),
  html_url: z.string().nullable().optional(),
});
export type IssueCommentItem = z.infer<typeof issueCommentItem>;

export const reviewItem = z.object({
  id: z.number(),
  user,
  body: z.string().nullable().optional(),
  state: z.string(),
  submitted_at: z.string().nullable().optional(),
  html_url: z.string().nullable().optional(),
});
export type ReviewItem = z.infer<typeof reviewItem>;

export const prDetail = z.object({
  additions: z.number(),
  deletions: z.number(),
  changed_files: z.number(),
});

export const repoInfo = z.object({
  full_name: z.string(),
  private: z.boolean(),
  default_branch: z.string().optional(),
});

export const searchCount = z.object({
  total_count: z.number(),
  items: z.array(z.object({ created_at: z.string() })).default([]),
});

/** Trailing number of a GitHub API URL, e.g. `.../pulls/123` -> 123. */
export function numberFromUrl(url: string): number | null {
  const m = url.match(/\/(\d+)\/?$/);
  return m ? Number(m[1]) : null;
}
