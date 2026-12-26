import type { Server as HttpServer } from 'node:http';
import type { Redis } from 'ioredis';
import { Server } from 'socket.io';
import type { LocationAck, LocationUpdate } from '@taskerrr/shared-types';
import { locationUpdateSchema } from '@taskerrr/validation';
import { LIMITS } from '../config/limits.ts';
import type { TokenService } from '../modules/auth/tokens.ts';
import { REALTIME_CHANNEL, type RealtimeMessage } from './publisher.ts';

export interface SocketUser {
  userId: string;
  driverId: string | null;
  isAdmin: boolean;
}

export interface SocketOptions {
  tokens: TokenService;
  corsOrigins: string[];
  /** A dedicated Redis connection in subscriber mode; relays messages published by the API and the worker. */
  subscriber?: Redis;
  /** Drivers also join `driver:{driverId}` (where offers arrive). */
  resolveDriverId?: (userId: string) => Promise<string | null>;
  onDriverLocation?: (userId: string, update: LocationUpdate) => Promise<LocationAck>;
}

/**
 * Socket.IO with a JWT handshake: unauthenticated sockets never connect.
 * Clients never pick rooms; the server joins them (APP_PERMISSIONS.md §10).
 */
export function attachSocketServer(httpServer: HttpServer, opts: SocketOptions) {
  const io = new Server(httpServer, {
    cors: { origin: opts.corsOrigins },
    pingInterval: LIMITS.socket.pingIntervalMs,
    pingTimeout: LIMITS.socket.pingTimeoutMs,
  });

  io.use(async (socket, next) => {
    const token: unknown = socket.handshake.auth?.token;
    if (typeof token !== 'string' || token.length === 0) return next(new Error('UNAUTHENTICATED'));
    const claims = await opts.tokens.verifyAccessToken(token);
    if (!claims) return next(new Error('UNAUTHENTICATED'));
    const driverId =
      claims.roles.includes('DRIVER') && opts.resolveDriverId
        ? await opts.resolveDriverId(claims.userId)
        : null;
    (socket.data as { user: SocketUser }).user = {
      userId: claims.userId,
      driverId,
      isAdmin: claims.roles.includes('ADMIN'),
    };
    next();
  });

  io.on('connection', (socket) => {
    const { user } = socket.data as { user: SocketUser };
    void socket.join(`user:${user.userId}`);
    if (user.driverId) void socket.join(`driver:${user.driverId}`);
    // SOS alerts and operations events (APP_PERMISSIONS.md §10).
    if (user.isAdmin) void socket.join('admin:ops');

    // Drivers may stream location over the socket instead of HTTP (plan §5.4). Same checks either way.
    socket.on(
      'driver:location',
      async (payload: unknown, ack?: (a: LocationAck | { error: string }) => void) => {
        if (!user.driverId || !opts.onDriverLocation) return ack?.({ error: 'FORBIDDEN' });
        const parsed = locationUpdateSchema.safeParse(payload);
        if (!parsed.success) return ack?.({ error: 'VALIDATION_FAILED' });
        try {
          ack?.(await opts.onDriverLocation(user.userId, parsed.data));
        } catch {
          ack?.({ error: 'REJECTED' });
        }
      },
    );
  });

  if (opts.subscriber) {
    const subscriber = opts.subscriber;
    void subscriber.subscribe(REALTIME_CHANNEL);
    subscriber.on('message', (channel, raw) => {
      if (channel !== REALTIME_CHANNEL) return;
      try {
        const msg = JSON.parse(raw) as RealtimeMessage;
        io.to(msg.room).emit(msg.event, msg.payload);
      } catch {
        // A malformed message is dropped; nothing waits on it (loop rules C).
      }
    });
  }

  return io;
}
