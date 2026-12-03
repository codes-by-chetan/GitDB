import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import {
  adminFetch,
  setCsrfToken,
  type SessionStateResponse,
  type SetupStateSummary,
} from '../api/client.js';

interface SessionContextValue {
  loading: boolean;
  authenticated: boolean;
  user?: string | undefined;
  setupState: SetupStateSummary | null;
  refreshSession: () => Promise<void>;
  loginWithBootstrap: (bootstrapToken: string) => Promise<void>;
  loginWithPassword: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [session, setSession] = useState<SessionStateResponse | null>(null);

  const refreshSession = useCallback(async () => {
    try {
      const next = await adminFetch<SessionStateResponse>('/admin/session');
      setCsrfToken(next.csrfToken);
      setSession(next);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  const loginWithBootstrap = useCallback(async (bootstrapToken: string) => {
    const res = await adminFetch<SessionStateResponse>('/admin/login', {
      method: 'POST',
      body: { bootstrapToken },
    });
    setCsrfToken(res.csrfToken);
    setSession(res);
  }, []);

  const loginWithPassword = useCallback(async (username: string, password: string) => {
    const res = await adminFetch<SessionStateResponse>('/admin/login', {
      method: 'POST',
      body: { username, password },
    });
    setCsrfToken(res.csrfToken);
    setSession(res);
  }, []);

  const logout = useCallback(async () => {
    await adminFetch<{ ok: boolean }>('/admin/logout', { method: 'POST' });
    setCsrfToken(undefined);
    await refreshSession();
  }, [refreshSession]);

  return (
    <SessionContext.Provider
      value={{
        loading,
        authenticated: Boolean(session?.authenticated),
        user: session?.user,
        setupState: session?.setupState ?? null,
        refreshSession,
        loginWithBootstrap,
        loginWithPassword,
        logout,
      }}
    >
      {children}
    </SessionContext.Provider>
  );
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) {
    throw new Error('useSession must be used inside SessionProvider');
  }
  return ctx;
}
