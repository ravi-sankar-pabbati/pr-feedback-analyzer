import { ApiError } from "../errors";

export interface RepoRef {
  owner: string;
  repo: string;
  /** Canonical URL, used as the unique project key. */
  url: string;
}

const NAME = /^[A-Za-z0-9_.-]+$/;

/** Parse `https://github.com/{owner}/{repo}` (tolerates trailing slash, `.git`, extra path, `www.`). */
export function parseRepoUrl(input: string): RepoRef {
  const bad = () =>
    new ApiError("invalid_repo_url", "Enter a repository URL like https://github.com/owner/repo.", 400);
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw bad();
  }
  if (!/^https?:$/.test(url.protocol) || !/^(www\.)?github\.com$/i.test(url.hostname)) throw bad();
  const [owner, rawRepo] = url.pathname.split("/").filter(Boolean);
  const repo = rawRepo?.replace(/\.git$/i, "");
  if (!owner || !repo || !NAME.test(owner) || !NAME.test(repo)) throw bad();
  return { owner, repo, url: `https://github.com/${owner}/${repo}` };
}
