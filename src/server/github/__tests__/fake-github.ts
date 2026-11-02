// In-memory stand-in for the GitHub REST API: pagination (Link headers), `since`, ETags,
// and an hourly request quota driven by an injectable clock.

export interface FakeClock {
  now: () => Date;
  advance: (ms: number) => void;
}

export function fakeClock(startIso = "2026-01-01T00:00:00.000Z"): FakeClock {
  let t = new Date(startIso).getTime();
  return { now: () => new Date(t), advance: (ms) => (t += ms) };
}

interface FakePr {
  id: number;
  number: number;
  title: string;
  user: { login: string; type: string } | null;
  state: string;
  created_at: string;
  updated_at: string;
  merged_at: string | null;
  closed_at: string | null;
  base: { ref: string };
  labels: { name: string }[];
  additions: number;
  deletions: number;
  changed_files: number;
}

export interface FakeComment {
  id: number;
  prNumber: number;
  login: string;
  type?: string;
  body: string;
  created_at: string;
  updated_at: string;
  path?: string;
  line?: number;
  diff_hunk?: string;
}

export interface FakeReview {
  id: number;
  prNumber: number;
  login: string;
  state: string;
  submitted_at: string;
}

const OWNER = "acme";
const REPO = "widgets";
const T0 = new Date("2025-06-01T00:00:00Z").getTime();
const HOUR = 3600_000;

export function makePr(n: number, overrides: Partial<FakePr> = {}): FakePr {
  const created = new Date(T0 + n * HOUR).toISOString();
  return {
    id: 1_000_000 + n,
    number: n,
    title: `PR ${n}`,
    user: { login: n % 5 === 0 ? "dependabot[bot]" : "alice", type: n % 5 === 0 ? "Bot" : "User" },
    state: n % 3 === 0 ? "open" : "closed",
    created_at: created,
    updated_at: created,
    merged_at: n % 3 === 1 ? new Date(T0 + n * HOUR + HOUR).toISOString() : null,
    closed_at: n % 3 === 0 ? null : new Date(T0 + n * HOUR + HOUR).toISOString(),
    base: { ref: "main" },
    labels: n % 2 ? [{ name: "bug" }] : [],
    additions: n * 2,
    deletions: n,
    changed_files: 1 + (n % 4),
    ...overrides,
  };
}

export class FakeGithub {
  prs: FakePr[] = [];
  reviewComments: FakeComment[] = [];
  issueComments: FakeComment[] = [];
  issuesOnly: FakeComment[] = []; // comments on plain issues (not PRs); share /issues/comments
  reviews: FakeReview[] = [];
  private remaining: number;
  private resetAtMs: number;
  /** Paths of every counted (core) request, in order. */
  calls: string[] = [];
  searchCalls = 0;
  failNextWith: number | null = null;

  constructor(
    private readonly clock: FakeClock,
    public readonly limit = 60,
    /** GitHub only refunds quota for 304 responses on authenticated requests. */
    public readonly authenticated = false,
  ) {
    this.remaining = limit;
    this.resetAtMs = clock.now().getTime() + HOUR;
  }

  addPrs(count: number): void {
    for (let n = 1; n <= count; n++) this.prs.push(makePr(n));
  }

  /** Review comments `perPr` on each PR; ids deliberately overlap with issue-comment ids. */
  addComments(perPr: number, kind: "review" | "issue" = "review"): void {
    let id = 50_000;
    for (const pr of this.prs) {
      for (let k = 0; k < perPr; k++) {
        const created = new Date(new Date(pr.created_at).getTime() + (k + 1) * 60_000).toISOString();
        const c: FakeComment = {
          id: id++,
          prNumber: pr.number,
          login: k % 3 === 2 ? "review-bot[bot]" : "bob",
          type: k % 3 === 2 ? "Bot" : "User",
          body: `comment ${k} on ${pr.number}`,
          created_at: created,
          updated_at: created,
          path: "src/a.ts",
          line: 10,
          diff_hunk: "@@ -1 +1 @@\n+x",
        };
        (kind === "review" ? this.reviewComments : this.issueComments).push(c);
      }
      id = 50_000 + (kind === "review" ? this.reviewComments.length : this.issueComments.length);
    }
  }

  /** Move the quota window forward (or let the injected clock do it). */
  private tick() {
    if (this.clock.now().getTime() >= this.resetAtMs) {
      this.remaining = this.limit;
      this.resetAtMs = this.clock.now().getTime() + HOUR;
    }
  }

  private headers(resource: string, extra: Record<string, string> = {}): Headers {
    const h = new Headers({ "content-type": "application/json", ...extra });
    h.set("x-ratelimit-resource", resource);
    h.set("x-ratelimit-limit", String(resource === "search" ? 10 : this.limit));
    h.set("x-ratelimit-remaining", String(resource === "search" ? 9 : this.remaining));
    h.set("x-ratelimit-reset", String(Math.floor(this.resetAtMs / 1000)));
    return h;
  }

  private paginate(items: unknown[], url: URL) {
    const perPage = Number(url.searchParams.get("per_page") ?? 30);
    const page = Number(url.searchParams.get("page") ?? 1);
    const last = Math.max(1, Math.ceil(items.length / perPage));
    const link = (p: number) => {
      const u = new URL(url.toString());
      u.searchParams.set("page", String(p));
      return u.toString();
    };
    const parts: string[] = [];
    if (page < last) parts.push(`<${link(page + 1)}>; rel="next"`, `<${link(last)}>; rel="last"`);
    return { body: items.slice((page - 1) * perPage, page * perPage), link: parts.join(", ") };
  }

  private commentJson(c: FakeComment, kind: "review" | "issue" | "issueOnly") {
    const base = { id: c.id, user: { login: c.login, type: c.type ?? "User" }, body: c.body, created_at: c.created_at, updated_at: c.updated_at, html_url: `https://github.com/${OWNER}/${REPO}/x/${c.id}` };
    if (kind === "review") {
      return { ...base, pull_request_url: `https://api.github.com/repos/${OWNER}/${REPO}/pulls/${c.prNumber}`, path: c.path, line: c.line, diff_hunk: c.diff_hunk, in_reply_to_id: null };
    }
    return { ...base, issue_url: `https://api.github.com/repos/${OWNER}/${REPO}/issues/${c.prNumber}` };
  }

  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    const path = url.pathname;
    const reqHeaders = new Headers(init?.headers);
    this.tick();

    const json = (body: unknown, status = 200, resource = "core", extra: Record<string, string> = {}) =>
      new Response(JSON.stringify(body), { status, headers: this.headers(resource, extra) });

    if (path === "/rate_limit") {
      return json({ resources: { core: { limit: this.limit, remaining: this.remaining, reset: Math.floor(this.resetAtMs / 1000) } } });
    }

    if (path === "/search/issues") {
      this.searchCalls++;
      const q = url.searchParams.get("q") ?? "";
      let list = [...this.prs];
      const created = q.match(/created:>=(\S+)/)?.[1];
      if (created) list = list.filter((p) => p.created_at >= created);
      const base = q.match(/base:(\S+)/)?.[1];
      if (base) list = list.filter((p) => p.base.ref === base);
      list.sort((a, b) => b.created_at.localeCompare(a.created_at));
      const page = Number(url.searchParams.get("page") ?? 1);
      const perPage = Number(url.searchParams.get("per_page") ?? 30);
      return json({ total_count: list.length, items: list.slice((page - 1) * perPage, page * perPage).map((p) => ({ created_at: p.created_at })) }, 200, "search");
    }

    // ---- core requests consume quota
    if (this.remaining <= 0) {
      return json({ message: "API rate limit exceeded for 1.2.3.4." }, 403);
    }
    this.remaining--;
    this.calls.push(`${path}?${[...url.searchParams].filter(([k]) => k !== "per_page").map(([k, v]) => `${k}=${v}`).join("&")}`);
    if (this.failNextWith) {
      const status = this.failNextWith;
      this.failNextWith = null;
      return json({ message: "boom" }, status);
    }

    const repoBase = `/repos/${OWNER}/${REPO}`;
    if (path === repoBase) return json({ full_name: `${OWNER}/${REPO}`, private: false, default_branch: "main" });
    if (path.startsWith("/repos/") && !path.startsWith(repoBase)) return json({ message: "Not Found" }, 404);

    if (path === `${repoBase}/pulls`) {
      let list = [...this.prs];
      const base = url.searchParams.get("base");
      if (base) list = list.filter((p) => p.base.ref === base);
      const sort = url.searchParams.get("sort") === "updated" ? "updated_at" : "created_at";
      list.sort((a, b) => b[sort].localeCompare(a[sort]));
      const etag = `"prs-${list[0]?.updated_at ?? "none"}-${list.length}"`;
      if (sort === "updated_at" && reqHeaders.get("if-none-match") === etag) {
        if (this.authenticated) {
          this.remaining++; // 304s are free for authenticated requests only
          this.calls.pop();
        }
        return new Response(null, { status: 304, headers: this.headers("core", { etag }) });
      }
      const { body, link } = this.paginate(list, url);
      return json(body, 200, "core", { ...(link ? { link } : {}), etag });
    }

    const commentKinds: [string, FakeComment[], "review" | "issue"][] = [
      [`${repoBase}/pulls/comments`, this.reviewComments, "review"],
      [`${repoBase}/issues/comments`, [...this.issueComments, ...this.issuesOnly], "issue"],
    ];
    for (const [p, source, kind] of commentKinds) {
      if (path !== p) continue;
      const since = url.searchParams.get("since");
      let list = source.filter((c) => !since || c.updated_at >= since);
      list = list.sort((a, b) => a.created_at.localeCompare(b.created_at));
      const { body, link } = this.paginate(list, url);
      return json(body.map((c) => this.commentJson(c as FakeComment, kind)), 200, "core", link ? { link } : {});
    }

    const reviewsMatch = path.match(new RegExp(`^${repoBase}/pulls/(\\d+)/reviews$`));
    if (reviewsMatch) {
      const n = Number(reviewsMatch[1]);
      const list = this.reviews.filter((r) => r.prNumber === n);
      return json(list.map((r) => ({ id: r.id, user: { login: r.login, type: "User" }, body: "", state: r.state, submitted_at: r.submitted_at, html_url: "x" })));
    }
    const detail = path.match(new RegExp(`^${repoBase}/pulls/(\\d+)$`));
    if (detail) {
      const pr = this.prs.find((p) => p.number === Number(detail[1]));
      return pr ? json(pr) : json({ message: "Not Found" }, 404);
    }
    return json({ message: "Not Found" }, 404);
  };
}
