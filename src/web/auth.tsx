import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError, setCsrfToken, setUnauthorizedHandler } from './api';
import type { UserDto } from '../shared/types';

interface AuthState {
  user: UserDto | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserDto | null>(null);
  const [loading, setLoading] = useState(true);
  const qc = useQueryClient();

  const reset = useCallback(() => {
    setUser(null);
    setCsrfToken('');
    qc.clear();
  }, [qc]);

  useEffect(() => {
    setUnauthorizedHandler(reset);
    api<{ user: UserDto | null; csrfToken: string | null }>('/api/auth/me')
      .then((r) => {
        setCsrfToken(r.csrfToken ?? '');
        setUser(r.user);
      })
      .catch((err) => {
        if (!(err instanceof ApiError && err.status === 401)) console.warn(err);
      })
      .finally(() => setLoading(false));
  }, [reset]);

  const login = useCallback(async (email: string, password: string) => {
    const r = await api<{ user: UserDto; csrfToken: string }>('/api/auth/login', { method: 'POST', body: { email, password } });
    setCsrfToken(r.csrfToken);
    setUser(r.user);
  }, []);

  const logout = useCallback(async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    reset();
  }, [reset]);

  return <AuthContext.Provider value={{ user, loading, login, logout }}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}
