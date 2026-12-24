"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api, ApiError, queryString } from "./api";
import { onChange, pollEvery, useLive } from "./live";
import type { Page } from "./types";

type Query = Record<string, string | number | boolean | undefined | null>;
export interface QueryState<T> { data: T | null; error: ApiError | null; loading: boolean; refreshing: boolean; reload: () => void }

/**
 * Loads one GET and keeps it fresh. `path: null` waits. The first load shows `loading`; a reload or a poll keeps the old data on
 * screen and sets `refreshing`, so tables do not flash. A slow answer to an older request never replaces a newer one.
 */
export function useQuery<T>(path: string | null, query?: Query, o: { poll?: number } = {}): QueryState<T> {
  const key = path === null ? null : `${path}${queryString(query)}`;
  // `key` and `tick` say which request an answer belongs to, so "refreshing" can be worked out rather than set from inside the effect.
  const [state, setState] = useState<{ key: string | null; tick: number; data: T | null; error: ApiError | null }>({ key: null, tick: -1, data: null, error: null });
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    if (key === null) return;
    const ctl = new AbortController();
    api.get<T>(path!, query, ctl.signal)
      .then((data) => { if (!ctl.signal.aborted) setState({ key, tick, data, error: null }); })
      .catch((e: unknown) => {
        if (ctl.signal.aborted) return;
        setState((s) => ({ key, tick, data: s.key === key ? s.data : null, error: e instanceof ApiError ? e : new ApiError(0, "Could not reach the Exora server.") }));
      });
    return () => ctl.abort();
    // `query` is covered by `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick]);

  // A screen that asks to be kept fresh reloads when the server says something changed, and on a timer as the backup.
  const every = pollEvery(o.poll, useLive());
  useEffect(() => (o.poll && key !== null ? onChange(reload) : undefined), [o.poll, key, reload]);
  useEffect(() => {
    if (!every || key === null) return;
    const t = setInterval(() => { if (document.visibilityState === "visible") reload(); }, every);
    return () => clearInterval(t);
  }, [every, key, reload]);

  const fresh = state.key === key;
  return { data: fresh ? state.data : null, error: fresh ? state.error : null, loading: key !== null && !fresh, refreshing: key !== null && (!fresh || state.tick !== tick), reload };
}

export interface ListState<T> {
  items: T[]; loading: boolean; refreshing: boolean; error: ApiError | null; page: number; hasNext: boolean; hasPrev: boolean;
  next: () => void; prev: () => void; reload: () => void;
}
/** Cursor paging (the API answers { items, nextCursor }). Going back reuses the cursor that opened the earlier page. Changing a filter returns to page 1. */
export function useCursorList<T>(path: string | null, query: Query, o: { poll?: number } = {}): ListState<T> {
  const sig = useMemo(() => JSON.stringify([path, query]), [path, query]);
  const [stack, setStack] = useState<{ sig: string; cursors: (string | undefined)[] }>({ sig, cursors: [undefined] });
  const cursors = stack.sig === sig ? stack.cursors : [undefined];
  const cursor = cursors[cursors.length - 1];
  const q = useQuery<Page<T>>(path, { ...query, cursor }, o);
  const nextCursor = q.data?.nextCursor ?? null;
  return {
    items: q.data?.items ?? [], loading: q.loading, refreshing: q.refreshing, error: q.error, page: cursors.length, hasNext: !!nextCursor, hasPrev: cursors.length > 1,
    next: () => nextCursor && setStack({ sig, cursors: [...cursors, nextCursor] }),
    prev: () => setStack({ sig, cursors: cursors.length > 1 ? cursors.slice(0, -1) : cursors }),
    reload: q.reload,
  };
}

/** Debounces a value (search boxes), so typing does not send a request per key. */
export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

export const errorText = (e: unknown): string => (e instanceof ApiError ? (e.problems.length ? `${e.message}: ${e.problems.slice(0, 3).join("; ")}` : e.message) : e instanceof Error ? e.message : "Something went wrong.");
