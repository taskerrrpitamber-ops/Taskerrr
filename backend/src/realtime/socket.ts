import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { LIMITS } from '../config/limits.ts';
import type { TokenService } from '../modules/auth/tokens.ts';

export interface SocketUser {
  userId: string;
}

/**
 * Socket.IO with a JWT handshake: unauthenticated sockets never connect.
 * Clients never pick rooms; the server joins them (APP_PERMISSIONS.md §10).
 */
export function attachSocketServer(
  httpServer: HttpServer,
  opts: { tokens: TokenService; corsOrigins: string[] },
) {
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
    (socket.data as { user: SocketUser }).user = { userId: claims.userId };
    next();
  });

  io.on('connection', (socket) => {
    const { user } = socket.data as { user: SocketUser };
    void socket.join(`user:${user.userId}`);
  });

  return io;
}
