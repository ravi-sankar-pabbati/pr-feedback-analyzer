import { describe, expect, it } from "vitest";
import { ApiError } from "../../errors";
import { GithubClient, RateLimitedError } from "../client";
import { RateLimitTracker, estimateDuration } from "../rate-limit";
import { parseRepoUrl } from "../repo-url";
import { FakeGithub, fakeClock } from "./fake-github";

const noSleep = async () => {};

function setup(limit = 60) {
  const clock = fakeClock();
  const fake = new FakeGithub(clock, limit);
  const client = new GithubClient({ fetchImpl: fake.fetch, now: clock.now, sleep: noSleep });
  return { clock, fake, client };
}

describe("parseRepoUrl", () => {
  it.each([
    ["https://github.com/getsentry/sentry", "getsentry", "sentry"],
    ["https://github.com/getsentry/sentry/", "getsentry", "sentry"],
    ["https://github.com/getsentry/sentry.git", "getsentry", "sentry"],
    ["https://www.github.com/getsentry/sentry/pulls", "getsentry", "sentry"],
    ["  https://github.com/a/b.c-d_e  ", "a", "b.c-d_e"],
  ])("accepts %s", (input, owner, repo) => {
    const r = parseRepoUrl(input);
    expect(r).toMatchObject({ owner, repo, url: `https://github.com/${owner}/${repo}` });
  });

  it.each(["", "not a url", "https://gitlab.com/a/b", "https://github.com/onlyowner", "https://github.com/a/b c"])(
    "rejects %j",
    (input) => {
      expect(() => parseRepoUrl(input)).toThrow(ApiError);
    },
  );
});

describe("RateLimitTracker / estimateDuration", () => {
  it("tracks headers, rolls over after reset, and ignores non-core resources", () => {
    const clock = fakeClock();
    const t = new RateLimitTracker(clock.now);
    const reset = Math.floor(clock.now().getTime() / 1000) + 600;
    t.updateFromHeaders(new Headers({ "x-ratelimit-limit": "60", "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) }));
    expect(t.blockedUntil()?.getTime()).toBe(reset * 1000);

    t.updateFromHeaders(new Headers({ "x-ratelimit-resource": "search", "x-ratelimit-limit": "10", "x-ratelimit-remaining": "9" }));
    expect(t.get().limit).toBe(60); // search headers didn't overwrite core

    clock.advance(601_000);
    expect(t.blockedUntil()).toBeNull();
    expect(t.get().remaining).toBe(60);
  });

  it("adds waiting time for every extra quota window", () => {
    const now = new Date("2026-01-01T00:00:00Z");
    const resetAt = new Date(now.getTime() + 20 * 60_000);
    expect(estimateDuration({ calls: 10, remaining: 60, limit: 60, resetAt, now })).toMatchObject({ waitSeconds: 0, resets: 0 });
    const e = estimateDuration({ calls: 150, remaining: 50, limit: 60, resetAt, now });
    expect(e.resets).toBe(2); // 100 over -> 2 more windows
    expect(e.waitSeconds).toBe(20 * 60 + 3600);
  });
});

describe("GithubClient", () => {
  it("parses Link pagination and sends the right headers", async () => {
    const { fake, client } = setup();
    fake.addPrs(250);
    const res = await client.get<unknown[]>("/repos/acme/widgets/pulls", { params: { per_page: 100, page: 1 } });
    expect(res.data).toHaveLength(100);
    expect(res.nextPage).toBe(2);
    expect(res.lastPage).toBe(3);
    const last = await client.get<unknown[]>("/repos/acme/widgets/pulls", { params: { per_page: 100, page: 3 } });
    expect(last.nextPage).toBeNull();
    expect(last.data).toHaveLength(50);
  });

  it("returns a friendly error for unknown repos", async () => {
    const { client } = setup();
    await expect(client.get("/repos/nobody/nothing")).rejects.toThrow(/not found or is private/);
  });

  it("retries 5xx responses then succeeds", async () => {
    const { fake, client } = setup();
    fake.failNextWith = 502;
    const res = await client.get("/repos/acme/widgets");
    expect(res.status).toBe(200);
  });

  it("raises RateLimitedError with the reset time, and blocks further calls locally until it passes", async () => {
    const { fake, clock, client } = setup(2);
    await client.get("/repos/acme/widgets");
    await client.get("/repos/acme/widgets");
    const err = await client.get("/repos/acme/widgets").catch((e) => e);
    expect(err).toBeInstanceOf(RateLimitedError);
    expect(err.message).toMatch(/Anonymous GitHub rate limit/);
    const before = fake.calls.length;
    await expect(client.get("/repos/acme/widgets")).rejects.toBeInstanceOf(RateLimitedError);
    expect(fake.calls.length).toBe(before); // blocked without hitting the network
    clock.advance(3601_000);
    await expect(client.get("/repos/acme/widgets")).resolves.toBeTruthy();
  });

  it("does not spend quota on /rate_limit", async () => {
    const { fake, client } = setup(60);
    const q = await client.fetchQuota();
    expect(q).toMatchObject({ limit: 60, remaining: 60 });
    expect(fake.calls).toHaveLength(0);
  });
});
