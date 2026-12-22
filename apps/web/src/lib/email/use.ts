"use client";

import { useEffect, useRef } from "react";
import { ApiError } from "@/lib/automation/api";
import { useQuery } from "@/lib/automation/hooks";

/** A sentence for a failed call. The API already words its refusals for people; anything else gets a calm general line. */
export const problemText = (e: unknown, fallback = "Something went wrong. Please try again."): string =>
  e instanceof ApiError ? (e.status === 0 ? "We couldn't reach the Exora server. Check your internet connection and try again." : e.message || fallback) : fallback;

/** The current time, read from a function so a screen's event handlers can use it without reading the clock while rendering. */
export const nowMs = () => Date.now();

/** Loads one GET when a screen opens (and again on `reload`), keeping the last answer on screen while it refreshes. Errors come back as plain sentences. */
export function useList<T>(path: string | null, query?: Record<string, string | number | boolean | undefined | null>, o?: { poll?: number }) {
  const q = useQuery<T>(path, query, o);
  return { data: q.data, error: q.error ? problemText(q.error) : null, loading: q.loading, reload: q.reload };
}

/** Runs `fn` every `ms` while the page is showing, and once when the person comes back to it. */
export function useInterval(fn: () => void, ms: number, on = true) {
  const f = useRef(fn);
  useEffect(() => { f.current = fn; });
  useEffect(() => {
    if (!on) return;
    const run = () => { if (document.visibilityState === "visible") f.current(); };
    const t = setInterval(run, ms);
    document.addEventListener("visibilitychange", run);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", run); };
  }, [ms, on]);
}
