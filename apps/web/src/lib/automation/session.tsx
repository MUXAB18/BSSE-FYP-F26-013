"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, ApiError, orgStore } from "./api";
import { roleCan, type Permission } from "./permissions";
import type { Me } from "./types";

type State =
  | { phase: "loading" }
  | { phase: "signed-out" }
  | { phase: "unreachable"; message: string }
  | { phase: "ready"; me: Me; orgId: string };

interface Session {
  state: State;
  /** Role in the active company, and whether it holds a permission. The API checks again on every call. */
  role: string | null;
  orgName: string | null;
  can: (p: Permission) => boolean;
  switchCompany: (orgId: string) => void;
  retry: () => void;
}
const Ctx = createContext<Session | null>(null);
export const useSession = () => {
  const s = useContext(Ctx);
  if (!s) throw new Error("useSession needs <SessionProvider>");
  return s;
};

/**
 * Who is signed in and which company they are acting in. Signing in and out is the app's own login (cookies); this only asks the API
 * who the cookie belongs to. In the demo workspace there is no server session, so the module says so instead of showing anything made up.
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ phase: "loading" });
  const [attempt, setAttempt] = useState(0);

  const settle = useCallback((me: Me, wanted: string | null) => {
    const chosen = me.memberships.find((m) => m.orgId === wanted) ?? me.memberships[0];
    if (!chosen) { orgStore.set(null); setState({ phase: "signed-out" }); return; }
    orgStore.set(chosen.orgId);
    setState({ phase: "ready", me, orgId: chosen.orgId });
  }, []);

  useEffect(() => {
    let live = true;
    api.get<Me>("/auth/me").then((me) => { if (live) settle(me, orgStore.remembered()); }).catch((e) => {
      if (!live) return;
      if (e instanceof ApiError && e.status === 401) setState({ phase: "signed-out" });
      else setState({ phase: "unreachable", message: e instanceof ApiError ? e.message : "The Exora server did not answer." });
    });
    return () => { live = false; };
  }, [attempt, settle]);

  useEffect(() => {
    const out = () => setState((s) => (s.phase === "ready" ? { phase: "signed-out" } : s));
    window.addEventListener("exora:signed-out", out);
    return () => window.removeEventListener("exora:signed-out", out);
  }, []);

  const value = useMemo<Session>(() => {
    const m = state.phase === "ready" ? state.me.memberships.find((x) => x.orgId === state.orgId) : undefined;
    const role = m?.role ?? null;
    return {
      state, role, orgName: m?.orgName ?? null,
      can: (p) => roleCan(role, p),
      switchCompany(orgId) { if (state.phase === "ready") settle(state.me, orgId); },
      retry() { setState({ phase: "loading" }); setAttempt((n) => n + 1); },
    };
  }, [state, settle]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
