import * as SecureStore from 'expo-secure-store';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { ApiError, NetworkError, api, bindAuth, setOrg, type Tokens } from '@/lib/api';
import { pickMembership, type Membership, type Portal } from '@/lib/roles';

const TOKENS = 'exora.tokens';
const SESSION = 'exora.session';

export interface Session { user: { id: string; name: string; email: string | null }; orgId: string; orgName: string; role: string; portal: Portal }
export type LoginError = 'badCredentials' | 'network' | 'tooMany' | 'noAccess' | 'generic';

interface Auth {
  ready: boolean;
  session: Session | null;
  login: (portal: Portal, email: string, password: string) => Promise<LoginError | null>;
  logout: () => Promise<void>;
}
const Ctx = createContext<Auth | null>(null);

interface LoginResponse { user: Session['user']; memberships: Membership[]; tokens: Tokens }

export function AuthProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const tokens = useRef<Tokens | null>(null);

  const persist = useCallback((t: Tokens | null, s: Session | null) => {
    tokens.current = t;
    setOrg(s?.orgId ?? null);
    setSession(s);
    if (t && s) { SecureStore.setItemAsync(TOKENS, JSON.stringify(t)).catch(() => {}); SecureStore.setItemAsync(SESSION, JSON.stringify(s)).catch(() => {}); }
    else { SecureStore.deleteItemAsync(TOKENS).catch(() => {}); SecureStore.deleteItemAsync(SESSION).catch(() => {}); }
  }, []);

  useEffect(() => {
    bindAuth(
      { get: () => tokens.current, set: (t) => { tokens.current = t; if (t) SecureStore.setItemAsync(TOKENS, JSON.stringify(t)).catch(() => {}); } },
      () => persist(null, null),
    );
    (async () => {
      try {
        const [t, s] = await Promise.all([SecureStore.getItemAsync(TOKENS), SecureStore.getItemAsync(SESSION)]);
        if (t && s) { tokens.current = JSON.parse(t) as Tokens; const sess = JSON.parse(s) as Session; setOrg(sess.orgId); setSession(sess); }
      } catch { /* start signed out */ }
      setReady(true);
    })();
  }, [persist]);

  const login = useCallback<Auth['login']>(async (portal, email, password) => {
    try {
      const r = await api<LoginResponse>('/v1/auth/login', { body: { email: email.trim().toLowerCase(), password }, auth: false });
      const m = pickMembership(r.memberships, portal);
      if (!m) {
        // Wrong door for this account: end the session we just opened so it is not left behind.
        tokens.current = r.tokens;
        await api('/v1/auth/logout', { method: 'POST' }).catch(() => {});
        tokens.current = null;
        return 'noAccess';
      }
      persist(r.tokens, { user: r.user, orgId: m.orgId, orgName: m.orgName, role: m.role, portal });
      return null;
    } catch (e) {
      if (e instanceof NetworkError) return 'network';
      if (e instanceof ApiError) return e.status === 429 ? 'tooMany' : e.status === 401 || e.status === 400 ? 'badCredentials' : 'generic';
      return 'generic';
    }
  }, [persist]);

  const logout = useCallback(async () => {
    await api('/v1/auth/logout', { method: 'POST' }).catch(() => {});
    persist(null, null);
  }, [persist]);

  const value = useMemo(() => ({ ready, session, login, logout }), [ready, session, login, logout]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): Auth {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
}
