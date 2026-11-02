export type Clock = () => Date;

export interface Quota {
  limit: number;
  remaining: number;
  /** When the current window resets (null until first observed). */
  resetAt: Date | null;
  /** True once the numbers come from GitHub rather than the anonymous default. */
  observed: boolean;
}

export const ANONYMOUS_LIMIT = 60;
export const TOKEN_LIMIT = 5000;

/** Tracks the core REST quota from response headers. Pure; the clock is injectable for tests. */
export class RateLimitTracker {
  private quota: Quota;

  constructor(
    private readonly now: Clock = () => new Date(),
    initialLimit = ANONYMOUS_LIMIT,
  ) {
    this.quota = { limit: initialLimit, remaining: initialLimit, resetAt: null, observed: false };
  }

  get(): Quota {
    // Once the reset time has passed, the window has rolled over.
    if (this.quota.resetAt && this.now() >= this.quota.resetAt) {
      this.quota = { ...this.quota, remaining: this.quota.limit, resetAt: null };
    }
    return { ...this.quota };
  }

  /** Update from `x-ratelimit-*` headers (also present on 304 and error responses). */
  updateFromHeaders(headers: Headers): void {
    // Search and GraphQL report their own quotas in the same headers; only track the core REST quota.
    const resource = headers.get("x-ratelimit-resource");
    if (resource && resource !== "core") return;
    const limit = Number(headers.get("x-ratelimit-limit"));
    const remaining = Number(headers.get("x-ratelimit-remaining"));
    const reset = Number(headers.get("x-ratelimit-reset"));
    if (!Number.isFinite(limit) || !Number.isFinite(remaining) || headers.get("x-ratelimit-limit") === null) return;
    this.quota = {
      limit,
      remaining,
      resetAt: Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000) : this.quota.resetAt,
      observed: true,
    };
  }

  /** Set from the free `/rate_limit` endpoint response (`resources.core`). */
  updateFromCore(core: { limit: number; remaining: number; reset: number }): void {
    this.quota = { limit: core.limit, remaining: core.remaining, resetAt: new Date(core.reset * 1000), observed: true };
  }

  /** Called when GitHub reports exhaustion without usable headers (e.g. secondary limit with retry-after). */
  markExhausted(resetAt: Date): void {
    this.quota = { ...this.quota, remaining: 0, resetAt, observed: true };
  }

  /** If the quota is spent and the window hasn't reset, when requests may resume; otherwise null. */
  blockedUntil(): Date | null {
    const q = this.get();
    return q.remaining <= 0 && q.resetAt ? q.resetAt : null;
  }
}

/**
 * Wall-clock estimate for `calls` requests, including waiting out hourly resets.
 * Pure function so the estimator can be tested without a clock or network.
 */
export function estimateDuration(opts: {
  calls: number;
  remaining: number;
  limit: number;
  resetAt: Date | null;
  now: Date;
  secondsPerCall?: number;
}): { seconds: number; waitSeconds: number; resets: number } {
  const perCall = opts.secondsPerCall ?? 0.6;
  const work = opts.calls * perCall;
  if (opts.calls <= opts.remaining) return { seconds: Math.round(work), waitSeconds: 0, resets: 0 };

  const resets = Math.ceil((opts.calls - opts.remaining) / opts.limit);
  const untilFirstReset = opts.resetAt ? Math.max(0, (opts.resetAt.getTime() - opts.now.getTime()) / 1000) : 3600;
  const waitSeconds = untilFirstReset + (resets - 1) * 3600;
  return { seconds: Math.round(work + waitSeconds), waitSeconds: Math.round(waitSeconds), resets };
}
