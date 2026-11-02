"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export class ClientApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly data?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ClientApiError";
  }
}

/** fetch wrapper that turns the server's `{error:{code,message}}` bodies into ClientApiError. */
export async function api<T = unknown>(url: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, headers, ...rest } = init;
  let res: Response;
  try {
    res = await fetch(url, {
      ...rest,
      headers: { ...(json !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      body: json !== undefined ? JSON.stringify(json) : rest.body,
    });
  } catch {
    throw new ClientApiError("network", "Can't reach the server. Is the app still running?");
  }
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ClientApiError(body?.error?.code ?? "error", body?.error?.message ?? `Request failed (${res.status}).`, body?.error);
  }
  return body as T;
}

export interface UseApi<T> {
  data: T | null;
  error: ClientApiError | null;
  loading: boolean;
  refresh: () => Promise<void>;
}

/** GET a JSON endpoint; optionally poll. `url = null` disables the request. */
export function useApi<T>(url: string | null, opts: { pollMs?: number } = {}): UseApi<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ClientApiError | null>(null);
  const [loading, setLoading] = useState(url !== null);
  const alive = useRef(true);

  const load = useCallback(async () => {
    if (url === null) return;
    try {
      const result = await api<T>(url);
      if (!alive.current) return;
      setData(result);
      setError(null);
    } catch (e) {
      if (alive.current) setError(e as ClientApiError);
    } finally {
      if (alive.current) setLoading(false);
    }
  }, [url]);

  useEffect(() => {
    alive.current = true;
    const first = setTimeout(() => void load(), 0);
    const poll = opts.pollMs && url ? setInterval(load, opts.pollMs) : undefined;
    return () => {
      alive.current = false;
      clearTimeout(first);
      if (poll) clearInterval(poll);
    };
  }, [load, url, opts.pollMs]);

  return { data, error, loading, refresh: load };
}
