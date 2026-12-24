"use client";

import { useAuth, useClerk } from "@clerk/nextjs";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode, useRef } from "react";
import { connectLive } from "./live";
import { api, ApiError, orgStore } from "./api";
import { roleCan, type Permission } from "./permissions";
import type { Me } from "./types";

/** `blocked`: signed in with Clerk, but there is nothing to show. `not-admin`: automation is for the administrator only. `no-company`: not a member of any company yet. `unverified`: the API did not accept the sign-in. */
type Fetched =
  | { phase: "loading" }
  | { phase: "unreachable"; message: string }
  | { phase: "blocked"; reason: "no-company" | "not-admin"; me: Me }
  | { phase: "blocked"; reason: "unverified" }
  | { phase: "ready"; me: Me; orgId: string };
type State = Fetched | { phase: "signed-out" };

interface Session {
  state: State;
  /** Role in the active company, and whether it holds a permission. The API checks again on every call. */
  role: string | null;
  orgName: string | null;
  can: (p: Permission) => boolean;
  switchCompany: (orgId: string) => void;
  /** Ends the Clerk session, then shows the sign-in screen. */
  signOut: () => Promise<void>;
  retry: () => void;
}
const Ctx = createContext<Session | null>(null);
export const useSession = () => {
  const s = useContext(Ctx);
  if (!s) throw new Error("useSession needs <SessionProvider>");
  return s;
};

/**
 * Who is signed in and which company they are acting in. Clerk signs people in (the same Clerk as the Exora app); this only asks the API who the
 * Clerk session belongs to and what they may do here. Nothing is shown for a signed-out visitor except the sign-in.
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const { isLoaded, isSignedIn, userId, getToken } = useAuth();
  const clerk = useClerk();
  // The answer is kept with the Clerk user it was for, so a different person signing in never sees the last person's company.
  const [fetched, setFetched] = useState<{ user: string; r: Fetched } | null>(null);
  const [attempt, setAttempt] = useState(0);

  const settle = useCallback((user: string, me: Me, wanted: string | null) => {
    if (!me.canUseAutomations) { orgStore.set(null); setFetched({ user, r: { phase: "blocked", reason: "not-admin", me } }); return; }
    const chosen = me.memberships.find((m) => m.orgId === wanted) ?? me.memberships[0];
    if (!chosen) { orgStore.set(null); setFetched({ user, r: { phase: "blocked", reason: "no-company", me } }); return; }
    orgStore.set(chosen.orgId);
    setFetched({ user, r: { phase: "ready", me, orgId: chosen.orgId } });
  }, []);

  useEffect(() => {
    if (!isLoaded || !isSignedIn || !userId) return;
    let live = true;
    api.get<Me>("/auth/me").then((me) => { if (live) settle(userId, me, orgStore.remembered()); }).catch((e) => {
      if (!live) return;
      const r: Fetched = e instanceof ApiError && e.status === 401 ? { phase: "blocked", reason: "unverified" } : { phase: "unreachable", message: e instanceof ApiError ? e.message : "The Exora server did not answer." };
      setFetched({ user: userId, r });
    });
    return () => { live = false; };
  }, [isLoaded, isSignedIn, userId, attempt, settle]);

  // The API turned a call down as not signed in, though Clerk says someone is: treat it as an unverified sign-in rather than showing stale data.
  useEffect(() => {
    const out = () => setFetched((f) => (f && f.r.phase === "ready" ? { user: f.user, r: { phase: "blocked", reason: "unverified" } } : f));
    window.addEventListener("exora:signed-out", out);
    return () => window.removeEventListener("exora:signed-out", out);
  }, []);

  const state = useMemo<State>(
    () => (!isLoaded ? { phase: "loading" } : !isSignedIn ? { phase: "signed-out" } : fetched && fetched.user === userId ? fetched.r : { phase: "loading" }),
    [isLoaded, isSignedIn, userId, fetched],
  );

  // Live updates for the chosen company, while the console is usable.
  const liveOrg = state.phase === "ready" ? state.orgId : null;
  const tokenRef = useRef(getToken);
  useEffect(() => { tokenRef.current = getToken; }, [getToken]);
  useEffect(() => (liveOrg ? connectLive(liveOrg, () => tokenRef.current()) : undefined), [liveOrg]);

  const value = useMemo<Session>(() => {
    const m = state.phase === "ready" ? state.me.memberships.find((x) => x.orgId === state.orgId) : undefined;
    const role = m?.role ?? null;
    return {
      state, role, orgName: m?.orgName ?? null,
      can: (p) => roleCan(role, p),
      switchCompany(orgId) { if (state.phase === "ready" && userId) settle(userId, state.me, orgId); },
      async signOut() { orgStore.set(null); setFetched(null); await clerk.signOut({ redirectUrl: "/automation" }); },
      retry() { setFetched(null); setAttempt((n) => n + 1); },
    };
  }, [state, settle, clerk, userId]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
