import { ApiError, createApiClient, type ApiClient } from '@taskerrr/api-client';
import type { AppKind, AuthUser } from '@taskerrr/shared-types';
import * as SecureStore from 'expo-secure-store';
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

const REFRESH_KEY = 'taskerrr.refreshToken';
const DEVICE_KEY = 'taskerrr.deviceId';

type Status = 'loading' | 'signedOut' | 'signedIn';

export interface Session {
  app: AppKind;
  status: Status;
  user: AuthUser | null;
  api: ApiClient;
  /** Runs an API call; on 401 it refreshes the tokens once and retries once (never loops). */
  authed: <T>(call: (api: ApiClient) => Promise<T>) => Promise<T>;
  requestOtp: (phone: string) => Promise<void>;
  verifyOtp: (phone: string, code: string) => Promise<void>;
  updateProfile: (patch: { fullName?: string; email?: string | null }) => Promise<void>;
  /** Fetch fresh tokens and user, e.g. after applying to drive adds the DRIVER role. */
  reload: () => Promise<void>;
  /** For the realtime socket handshake (always the newest token). */
  getAccessToken: () => string | undefined;
  /** Single-flight token refresh; false when the session is gone. */
  refreshTokens: () => Promise<boolean>;
  logout: () => Promise<void>;
}

const SessionContext = createContext<Session | null>(null);

/** Not a secret: only used so OTP limits count per handset rather than per shared mobile IP. */
function newDeviceId(): string {
  let id = '';
  for (let i = 0; i < 32; i++) id += Math.floor(Math.random() * 16).toString(16);
  return `m-${id}`;
}

export function SessionProvider({
  baseUrl,
  app,
  children,
}: {
  baseUrl: string;
  app: AppKind;
  children: ReactNode;
}) {
  const [status, setStatus] = useState<Status>('loading');
  const [user, setUser] = useState<AuthUser | null>(null);
  const accessToken = useRef<string | undefined>(undefined);
  const deviceId = useRef<string | undefined>(undefined);
  const refreshing = useRef<Promise<boolean> | null>(null);

  const api = useMemo(
    () =>
      createApiClient({
        baseUrl,
        getAccessToken: () => accessToken.current,
        getDeviceId: () => deviceId.current,
      }),
    [baseUrl],
  );

  const signOutLocally = useCallback(async () => {
    accessToken.current = undefined;
    await SecureStore.deleteItemAsync(REFRESH_KEY);
    setUser(null);
    setStatus('signedOut');
  }, []);

  /** Single-flight: parallel 401s share one refresh, so the server never sees a double refresh. */
  const refreshTokens = useCallback((): Promise<boolean> => {
    refreshing.current ??= (async () => {
      try {
        const stored = await SecureStore.getItemAsync(REFRESH_KEY);
        if (!stored) return false;
        const tokens = await api.refresh(stored);
        accessToken.current = tokens.accessToken;
        await SecureStore.setItemAsync(REFRESH_KEY, tokens.refreshToken);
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
          await signOutLocally();
          throw error;
        }
        return call(api); // exactly one retry (loop rules B4)
      }
    },
    [api, refreshTokens, signOutLocally],
  );

  // Restore the session once at start-up. Empty deps on purpose: runs once, cannot loop (B7).
  useEffect(() => {
    let active = true;
    void (async () => {
      deviceId.current = (await SecureStore.getItemAsync(DEVICE_KEY)) ?? undefined;
      if (!deviceId.current) {
        deviceId.current = newDeviceId();
        await SecureStore.setItemAsync(DEVICE_KEY, deviceId.current);
      }
      const restored = (await refreshTokens()) ? await api.me().catch(() => null) : null;
      if (!active) return;
      if (restored) {
        setUser(restored);
        setStatus('signedIn');
      } else {
        await signOutLocally();
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const value = useMemo<Session>(
    () => ({
      app,
      status,
      user,
      api,
      authed,
      requestOtp: async (phone) => {
        await api.requestOtp(phone);
      },
      verifyOtp: async (phone, code) => {
        const login = await api.verifyOtp(phone, code);
        accessToken.current = login.accessToken;
        await SecureStore.setItemAsync(REFRESH_KEY, login.refreshToken);
        setUser(login.user);
        setStatus('signedIn');
      },
      updateProfile: async (patch) => {
        setUser(await authed((c) => c.updateMe(patch)));
      },
      getAccessToken: () => accessToken.current,
      refreshTokens,
      reload: async () => {
        if (!(await refreshTokens())) {
          await signOutLocally();
          return;
        }
        setUser(await api.me());
      },
      logout: async () => {
        await authed((c) => c.logout()).catch(() => undefined);
        await signOutLocally();
      },
    }),
    [app, status, user, api, authed, refreshTokens, signOutLocally],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession() must be used inside <SessionProvider>');
  return session;
}

/** User-facing text for an API error. */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const retry = error.body?.error.details?.retryAfterSeconds;
    if (typeof retry === 'number')
      return `${error.message} (try again in ${Math.ceil(retry / 60)} min)`;
    return error.message;
  }
  return 'No connection to Taskerrr. Check your internet and try again.';
}
