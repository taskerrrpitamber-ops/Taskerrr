import type { SocketPayloads } from '@taskerrr/shared-types';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { io, type Socket } from 'socket.io-client';
import { useSession } from './session.tsx';

type Handler<E extends keyof SocketPayloads> = (payload: SocketPayloads[E]) => void;

interface Realtime {
  connected: boolean;
  socket: Socket | null;
  /** Bumps on every (re)connect and every return to the foreground: screens re-fetch over REST (AI rule R-53). */
  resyncTick: number;
}

const Ctx = createContext<Realtime>({ connected: false, socket: null, resyncTick: 0 });

/** Minimum gap between token refreshes triggered by socket auth errors, so a bad token can't cause a loop. */
const AUTH_RETRY_GAP_MS = 30_000;

export function RealtimeProvider({ baseUrl, children }: { baseUrl: string; children: ReactNode }) {
  const { status, getAccessToken, refreshTokens } = useSession();
  const [socket, setSocket] = useState<Socket | null>(null);
  const [connected, setConnected] = useState(false);
  const [resyncTick, setResyncTick] = useState(0);
  const lastAuthRetry = useRef(0);

  useEffect(() => {
    if (status !== 'signedIn') return;
    // Loop rules B4: unlimited reconnects, backoff 1 s → 30 s with jitter. `auth` as a function sends the newest token.
    const s = io(baseUrl, {
      transports: ['websocket'],
      auth: (cb) => cb({ token: getAccessToken() }),
      reconnectionDelay: 1000,
      reconnectionDelayMax: 30_000,
      randomizationFactor: 0.5,
    });
    s.on('connect', () => {
      setConnected(true);
      setResyncTick((n) => n + 1);
    });
    s.on('disconnect', () => setConnected(false));
    s.on('connect_error', (err) => {
      // Server middleware errors are not retried by socket.io; refresh the token once, then try again.
      if (
        err.message !== 'UNAUTHENTICATED' ||
        Date.now() - lastAuthRetry.current < AUTH_RETRY_GAP_MS
      )
        return;
      lastAuthRetry.current = Date.now();
      void refreshTokens().then((ok) => ok && s.connect());
    });
    setSocket(s);
    const sub = AppState.addEventListener(
      'change',
      (state) => state === 'active' && setResyncTick((n) => n + 1),
    );
    return () => {
      sub.remove();
      s.removeAllListeners();
      s.close();
      setSocket(null);
      setConnected(false);
    };
  }, [status, baseUrl, getAccessToken, refreshTokens]);

  return <Ctx.Provider value={{ connected, socket, resyncTick }}>{children}</Ctx.Provider>;
}

export const useRealtime = () => useContext(Ctx);

/** Subscribe to one socket event for as long as the component is mounted. */
export function useRealtimeEvent<E extends keyof SocketPayloads>(event: E, handler: Handler<E>) {
  const { socket } = useRealtime();
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!socket) return;
    const listener = (payload: SocketPayloads[E]) => ref.current(payload);
    socket.on(event as string, listener as (...args: unknown[]) => void);
    return () => {
      socket.off(event as string, listener as (...args: unknown[]) => void);
    };
  }, [socket, event]);
}
