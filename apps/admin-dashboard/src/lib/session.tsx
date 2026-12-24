'use client';

import { ApiError, createApiClient, type ApiClient } from '@taskerrr/api-client';
import type { AuthUser } from '@taskerrr/shared-types';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

// Admin web session. The refresh token lives in sessionStorage (cleared when the tab closes) and the access
// token only in memory. Moving to httpOnly cookies is a later hardening step (Phase 14).
const REFRESH_KEY = 'taskerrr.admin.refreshToken';
const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

type Status = 'loading' | 'signedOut' | 'signedIn';

interface AdminSession {
  status: Status;
  user: AuthUser | null;
  isAdmin: boolean;
  authed: <T>(call: (api: ApiClient) => Promise<T>) => Promise<T>;
  requestOtp: (phone: string) => Promise<void>;
  verifyOtp: (phone: string, code: string) => Promise<void>;
  logout: () => Promise<void>;
}

const Ctx = createContext<AdminSession | null>(null);

export function AdminSessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [user, setUser] = useState<AuthUser | null>(null);
  const accessToken = useRef<string | undefined>(undefined);
  const refreshing = useRef<Promise<boolean> | null>(null);
  const api = useMemo(
    () => createApiClient({ baseUrl: API_URL, getAccessToken: () => accessToken.current }),
    [],
  );

  const signOutLocally = useCallback(() => {
    accessToken.current = undefined;
    sessionStorage.removeItem(REFRESH_KEY);
    setUser(null);
    setStatus('signedOut');
  }, []);

  /** Single-flight refresh (loop rules B4: no parallel or repeated refresh storms). */
  const refreshTokens = useCallback((): Promise<boolean> => {
    refreshing.current ??= (async () => {
      try {
        const stored = sessionStorage.getItem(REFRESH_KEY);
        if (!stored) return false;
        const tokens = await api.refresh(stored);
        accessToken.current = tokens.accessToken;
        sessionStorage.setItem(REFRESH_KEY, tokens.refreshToken);
        return true;
      } catch {
        return false;
      } finally {
        refreshing.current = null;
      }
    })();
    return refreshing.current;
  }, [api]);

  const authed = useCallback(
    async <T,>(call: (client: ApiClient) => Promise<T>): Promise<T> => {
      try {
        return await call(api);
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 401) throw error;
        if (!(await refreshTokens())) {
          signOutLocally();
          throw error;
        }
        return call(api); // exactly one retry
      }
    },
    [api, refreshTokens, signOutLocally],
  );

  // Restore once on load. Empty deps on purpose: runs once, cannot loop (B7).
  useEffect(() => {
    let active = true;
    void (async () => {
      const me = (await refreshTokens()) ? await api.me().catch(() => null) : null;
      if (!active) return;
      if (me) {
        setUser(me);
        setStatus('signedIn');
      } else signOutLocally();
    })();
    return () => {
      active = false;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const value = useMemo<AdminSession>(
    () => ({
      status,
      user,
      isAdmin: user?.roles.includes('ADMIN') ?? false,
      authed,
      requestOtp: async (phone) => {
        await api.requestOtp(phone);
      },
      verifyOtp: async (phone, code) => {
        const login = await api.verifyOtp(phone, code);
        accessToken.current = login.accessToken;
        sessionStorage.setItem(REFRESH_KEY, login.refreshToken);
        setUser(login.user);
        setStatus('signedIn');
      },
      logout: async () => {
        await authed((c) => c.logout()).catch(() => undefined);
        signOutLocally();
      },
    }),
    [status, user, authed, api, signOutLocally],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAdminSession(): AdminSession {
  const session = useContext(Ctx);
  if (!session) throw new Error('useAdminSession() must be used inside <AdminSessionProvider>');
  return session;
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return 'Cannot reach the Taskerrr API.';
}
