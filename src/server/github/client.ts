import { ApiError } from "../errors";
import { RateLimitTracker, type Clock, type Quota } from "./rate-limit";

/** Overridable so the end-to-end test can point the app at a local fake (see scripts/e2e.ts). */
const API = process.env.GITHUB_API_URL ?? "https://api.github.com";

export class RateLimitedError extends Error {
  constructor(
    public readonly resetAt: Date,
    public readonly authenticated: boolean,
  ) {
    super(
      authenticated
        ? "GitHub rate limit reached."
        : "Anonymous GitHub rate limit reached (60 requests/hour). Add a GitHub token in Settings for 5,000/hour.",
    );
    this.name = "RateLimitedError";
  }
}

export interface GithubResponse<T> {
  status: number;
  notModified: boolean;
  data: T;
  etag: string | null;
  nextPage: number | null;
  lastPage: number | null;
}

export interface GetOptions {
  params?: Record<string, string | number | undefined>;
  etag?: string | null;
  /** Skip the local "quota exhausted" pre-check (used for the free /rate_limit call). */
  free?: boolean;
}

export interface GithubClientOptions {
  token?: string | null;
  fetchImpl?: typeof fetch;
  tracker?: RateLimitTracker;
  now?: Clock;
  /** Milliseconds to wait between 5xx retries; injectable so tests don't sleep. */
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
}

function parseLink(link: string | null): { next: number | null; last: number | null } {
  const out = { next: null as number | null, last: null as number | null };
  if (!link) return out;
  for (const part of link.split(",")) {
    const m = part.match(/<([^>]+)>;\s*rel="(\w+)"/);
    if (!m) continue;
    const page = Number(new URL(m[1]).searchParams.get("page"));
    if (m[2] === "next") out.next = page;
    if (m[2] === "last") out.last = page;
  }
  return out;
}

/** Minimal GitHub REST client: quota tracking, ETags, 5xx retry, and typed errors. Uses plain fetch. */
export class GithubClient {
  readonly tracker: RateLimitTracker;
  private readonly fetchImpl: typeof fetch;
  private readonly now: Clock;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly maxRetries: number;
  private readonly token: string | null;

  constructor(opts: GithubClientOptions = {}) {
    this.token = opts.token ?? null;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.now = opts.now ?? (() => new Date());
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.maxRetries = opts.maxRetries ?? 3;
    this.tracker = opts.tracker ?? new RateLimitTracker(this.now, this.token ? 5000 : 60);
  }

  get authenticated(): boolean {
    return this.token !== null;
  }

  private buildUrl(path: string, params?: GetOptions["params"]): string {
    const url = new URL(path.startsWith("http") ? path : `${API}${path}`);
    for (const [k, v] of Object.entries(params ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
    return url.toString();
  }

  async get<T = unknown>(path: string, opts: GetOptions = {}): Promise<GithubResponse<T>> {
    if (!opts.free) {
      const blocked = this.tracker.blockedUntil();
      if (blocked) throw new RateLimitedError(blocked, this.authenticated);
    }

    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "pr-feedback-analyzer",
    };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    if (opts.etag) headers["If-None-Match"] = opts.etag;

    const url = this.buildUrl(path, opts.params);
    let res!: Response;
    for (let attempt = 0; ; attempt++) {
      res = await this.fetchImpl(url, { headers });
      this.tracker.updateFromHeaders(res.headers);
      if (res.status >= 500 && attempt < this.maxRetries) {
        await this.sleep(500 * 2 ** attempt);
        continue;
      }
      break;
    }

    if (res.status === 304) {
      return { status: 304, notModified: true, data: undefined as T, etag: opts.etag ?? null, nextPage: null, lastPage: null };
    }
    if (res.ok) {
      const link = parseLink(res.headers.get("link"));
      return {
        status: res.status,
        notModified: false,
        data: (await res.json()) as T,
        etag: res.headers.get("etag"),
        nextPage: link.next,
        lastPage: link.last,
      };
    }
    throw await this.toError(res);
  }

  private isNonCore(res: Response): boolean {
    const resource = res.headers.get("x-ratelimit-resource");
    return !!resource && resource !== "core" && res.headers.get("x-ratelimit-remaining") === "0";
  }

  private async toError(res: Response): Promise<Error> {
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    const message = body.message ?? res.statusText;

    if ((res.status === 403 || res.status === 429) && this.isNonCore(res)) {
      return new ApiError("search_rate_limited", "GitHub search rate limit reached; try again in a minute.", 429);
    }
    if (res.status === 403 || res.status === 429) {
      const remaining = res.headers.get("x-ratelimit-remaining");
      const retryAfter = Number(res.headers.get("retry-after"));
      const reset = Number(res.headers.get("x-ratelimit-reset"));
      const limited = remaining === "0" || res.status === 429 || /rate limit/i.test(message);
      if (limited) {
        const resetAt =
          Number.isFinite(retryAfter) && retryAfter > 0
            ? new Date(this.now().getTime() + retryAfter * 1000)
            : Number.isFinite(reset) && reset > 0
              ? new Date(reset * 1000)
              : new Date(this.now().getTime() + 60_000);
        this.tracker.markExhausted(resetAt);
        return new RateLimitedError(resetAt, this.authenticated);
      }
    }
    if (res.status === 404) {
      return new ApiError(
        "repo_not_found",
        "Repository not found or is private. Private repositories need a GitHub token with access.",
        404,
      );
    }
    if (res.status === 401) {
      return new ApiError("github_auth_failed", "GitHub rejected the token. Check or replace it in Settings.", 401);
    }
    return new ApiError("github_error", `GitHub returned ${res.status}: ${message}`, 502);
  }

  /** Free call that does not consume quota; syncs the tracker with GitHub's view. */
  async fetchQuota(): Promise<Quota> {
    const res = await this.get<{ resources: { core: { limit: number; remaining: number; reset: number } } }>("/rate_limit", {
      free: true,
    });
    this.tracker.updateFromCore(res.data.resources.core);
    return this.tracker.get();
  }
}
