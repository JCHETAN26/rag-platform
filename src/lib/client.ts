"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/** Calls the REST API with the dashboard session cookie. */
export const api = async <T>(path: string, init?: RequestInit): Promise<T> => {
  const isForm = init?.body instanceof FormData;
  const res = await fetch(`/api/v1${path}`, {
    ...init,
    headers: {
      ...(init?.body && !isForm ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.success) {
    throw new Error(body?.error?.message ?? `Request failed (${res.status})`);
  }
  return body.data as T;
};

/**
 * Loads `path`. When `refreshMs` returns a number for the latest data, the
 * request is repeated after that many milliseconds; this is how a page polls
 * only while something is still in progress.
 */
export const useApi = <T>(
  path: string,
  refreshMs?: (data: T) => number | undefined,
) => {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refreshRef = useRef(refreshMs);
  useEffect(() => {
    refreshRef.current = refreshMs;
  });

  // bumping the version restarts the load and polling cycle
  const [version, setVersion] = useState(0);
  const waiters = useRef<(() => void)[]>([]);

  /** Reloads now; resolves once the fresh data has arrived. */
  const reload = useCallback(
    () =>
      new Promise<void>((resolve) => {
        waiters.current.push(resolve);
        setVersion((v) => v + 1);
      }),
    [],
  );

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const settle = () => {
      for (const resolve of waiters.current.splice(0)) resolve();
    };

    const tick = () => {
      api<T>(path).then(
        (next) => {
          settle();
          if (cancelled) return;
          setData(next);
          setError(null);
          const delay = refreshRef.current?.(next);
          if (delay) timer = setTimeout(tick, delay);
        },
        (e: unknown) => {
          settle();
          if (cancelled) return;
          setError(e instanceof Error ? e.message : "Something went wrong");
        },
      );
    };
    tick();

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [path, version]);

  return { data, error, reload, loading: data === null && error === null };
};

export const formatMs = (ms: number | null | undefined) => {
  if (ms === null || ms === undefined) return "–";
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
};

export const formatDate = (value: string | null | undefined) =>
  value
    ? new Date(value).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "–";

export const formatBytes = (bytes: number | null | undefined) => {
  if (!bytes) return "–";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
};
