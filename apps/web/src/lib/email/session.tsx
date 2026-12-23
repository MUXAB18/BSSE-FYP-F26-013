"use client";

import { useAuth } from "@clerk/nextjs";
import { can as roleCan, type EmailStatusDto, type Permission } from "@exora/shared";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { api, ApiError, orgStore } from "@/lib/automation/api";
import type { Me } from "@/lib/automation/types";
import { holdLive, useLiveReload, useLiveStatus } from "./live";
import { useInterval } from "./use";

type State =
  | { phase: "loading" }
  | { phase: "signed-out" }
  | { phase: "unreachable"; message: string }
  | { phase: "no-company"; me: Me }
  | { phase: "ready"; me: Me; orgId: string; orgName: string; role: string };

interface EmailSession {
  state: State;
  /** Whether the signed-in person's role holds this permission. The API checks again on every call; this only decides what to show. */
  can: (p: Permission) => boolean;
  /** Can they send, and which of their accounts need them to sign in again. Null until known, or when they cannot use email at all. */
  status: EmailStatusDto | null;
  refreshStatus: () => void;
  retry: () => void;
}
const Ctx = createContext<EmailSession | null>(null);
const never = () => () => {};
const WAITING: State = { phase: "loading" };
/**
 * Every screen that reads the session says "loading" for its own first (hydrating) render. The provider sits higher up and may have settled by the
 * time a page's own part of the tree hydrates, so it cannot promise that screen agrees with what the server sent.
 */
export const useEmailSession = (): EmailSession => {
  const s = useContext(Ctx);
  if (!s) throw new Error("useEmailSession needs <EmailSessionProvider>");
  const mounted = useSyncExternalStore(never, () => true, () => false);
  return useMemo(() => (mounted ? s : { ...s, state: WAITING, status: null, can: () => false }), [mounted, s]);
};

/**
 * Who is signed in and which company they are acting in, for the email screens and the reconnect notice. It uses the same Clerk sign-in as the
 * rest of the app and asks the Exora API, once per page load, who that is. Someone in the demo workspace has no Clerk session, so nothing is asked
 * and the email screens say so plainly.
 */
export function EmailSessionProvider({ children }: { children: ReactNode }) {
  const { isLoaded, isSignedIn, userId } = useAuth();
  const [fetched, setFetched] = useState<{ user: string; s: State } | null>(null);
  const [status, setStatus] = useState<{ org: string; s: EmailStatusDto } | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!isLoaded || !isSignedIn || !userId) return;
    let live = true;
    api.get<Me>("/auth/me").then((me) => {
      if (!live) return;
      const m = me.memberships.find((x) => x.orgId === orgStore.remembered()) ?? me.memberships[0];
      if (!m) { orgStore.set(null); setFetched({ user: userId, s: { phase: "no-company", me } }); return; }
      orgStore.set(m.orgId);
      setFetched({ user: userId, s: { phase: "ready", me, orgId: m.orgId, orgName: m.orgName, role: m.role } });
    }).catch((e) => {
      if (!live) return;
      setFetched({ user: userId, s: { phase: "unreachable", message: e instanceof ApiError && e.status === 401 ? "We couldn't confirm your sign-in. Please sign in again." : "We couldn't reach the Exora server. Please try again in a moment." } });
    });
    return () => { live = false; };
  }, [isLoaded, isSignedIn, userId, attempt]);

  const state = useMemo<State>(
    () => (!isLoaded ? { phase: "loading" } : !isSignedIn ? { phase: "signed-out" } : fetched && fetched.user === userId ? fetched.s : { phase: "loading" }),
    [isLoaded, isSignedIn, userId, fetched],
  );
  const role = state.phase === "ready" ? state.role : null, orgId = state.phase === "ready" ? state.orgId : null;
  const canRead = !!role && roleCan(role as never, "email.read");

  const loadStatus = useCallback(() => {
    if (!orgId || !canRead) return;
    api.get<EmailStatusDto>("/email/status").then((s) => setStatus({ org: orgId, s })).catch(() => undefined);   // a notice that cannot load is simply not shown
  }, [orgId, canRead]);
  useEffect(() => { loadStatus(); }, [loadStatus]);
  const liveOn = useLiveStatus();
  useEffect(() => (orgId && canRead ? holdLive() : undefined), [orgId, canRead]);                 // one live socket for the whole tab
  useLiveReload(loadStatus, ["account"]);
  useInterval(loadStatus, liveOn ? 30 * 60_000 : 5 * 60_000, !!orgId && canRead);                 // a slow safety net; the socket does the quick work

  const value = useMemo<EmailSession>(() => ({
    state, can: (p) => !!role && roleCan(role as never, p), status: status && status.org === orgId ? status.s : null,
    refreshStatus: loadStatus, retry: () => { setFetched(null); setAttempt((n) => n + 1); },
  }), [state, role, status, orgId, loadStatus]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
