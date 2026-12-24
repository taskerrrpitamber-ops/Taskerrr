import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io as connect, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTokenService } from '../src/modules/auth/tokens.ts';
import { attachSocketServer } from '../src/realtime/socket.ts';
import { testEnv } from './helpers.ts';

let httpServer: Server;
let url: string;
let ioServer: ReturnType<typeof attachSocketServer>;
const clients: Socket[] = [];

beforeAll(async () => {
  httpServer = createServer();
  ioServer = attachSocketServer(httpServer, {
    tokens: createTokenService(testEnv.JWT_SECRET),
    corsOrigins: [],
  });
  await new Promise<void>((resolve) => httpServer.listen(0, resolve));
  url = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  clients.forEach((c) => c.close());
  await ioServer.close();
});

function open(auth: Record<string, unknown>) {
  const socket = connect(url, { auth, transports: ['websocket'], reconnection: false });
  clients.push(socket);
  return new Promise<'connected' | string>((resolve) => {
    socket.on('connect', () => resolve('connected'));
    socket.on('connect_error', (err) => resolve(err.message));
  });
}

const sign = (secret: string) =>
  createTokenService(secret).signAccessToken({
    userId: 'user-123',
    sessionId: 'session-1',
    roles: ['CUSTOMER'],
  });

describe('socket handshake (APP_PERMISSIONS.md §10)', () => {
  it('rejects a connection without a token', async () => {
    expect(await open({})).toBe('UNAUTHENTICATED');
  });

  it('rejects a token signed with the wrong secret', async () => {
    expect(await open({ token: await sign('wrong-secret-0123456789abcdef0123456789') })).toBe(
      'UNAUTHENTICATED',
    );
  });

  it('accepts a valid token and joins the user room', async () => {
    expect(await open({ token: await sign(testEnv.JWT_SECRET) })).toBe('connected');
    const rooms = [...ioServer.of('/').adapter.rooms.keys()];
    expect(rooms).toContain('user:user-123');
  });
});
