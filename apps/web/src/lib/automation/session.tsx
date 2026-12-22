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
  /** Ends this console's session on the server, then shows the sign-in screen. */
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
 * Who is signed in and which company they are acting in. The console has its own sign-in (its own cookies, /api/automation/session); this
 * only asks the API who the cookie belongs to. `knownSignedOut` is the server's hint that there is no cookie at all, so the sign-in screen
 * shows at once instead of after a blank loading state.
 */
export function SessionProvider({ children, knownSignedOut = false }: { children: ReactNode; knownSignedOut?: boolean }) {
  const [state, setState] = useState<State>(knownSignedOut ? { phase: "signed-out" } : { phase: "loading" });
  const [attempt, setAttempt] = useState(0);

  const settle = useCallback((me: Me, wanted: string | null) => {
    const chosen = me.memberships.find((m) => m.orgId === wanted) ?? me.memberships[0];
    if (!chosen) { orgStore.set(null); setState({ phase: "signed-out" }); return; }
    orgStore.set(chosen.orgId);
    setState({ phase: "ready", me, orgId: chosen.orgId });
  }, []);

  useEffect(() => {
    if (knownSignedOut && attempt === 0) return;
    let live = true;
    api.get<Me>("/auth/me").then((me) => { if (live) settle(me, orgStore.remembered()); }).catch((e) => {
      if (!live) return;
      if (e instanceof ApiError && e.status === 401) setState({ phase: "signed-out" });
      else setState({ phase: "unreachable", message: e instanceof ApiError ? e.message : "The Exora server did not answer." });
    });
    return () => { live = false; };
  }, [attempt, settle, knownSignedOut]);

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
      async signOut() {
        await fetch("/api/automation/session", { method: "DELETE", headers: { "x-exora-client": "web" } }).catch(() => undefined);
        orgStore.set(null);
        setState({ phase: "signed-out" });
      },
    };
  }, [state, settle]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
