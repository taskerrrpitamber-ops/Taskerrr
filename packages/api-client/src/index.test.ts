import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient } from './index.ts';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function setup(responses: Array<Response | Error>) {
  const fetchImpl = vi.fn(async () => {
    const next = responses.shift();
    if (next instanceof Error) throw next;
    if (!next) throw new Error('no more responses');
    return next;
  });
  const client = createApiClient({ baseUrl: 'http://api.test', fetchImpl, sleep: async () => {} });
  return { client, fetchImpl };
}

describe('api client retries (loop rules B4)', () => {
  it('retries GET up to 3 times on 5xx, then gives up', async () => {
    const { client, fetchImpl } = setup([
      json(503, {}),
      json(503, {}),
      json(503, {}),
      json(503, {}),
    ]);
    await expect(client.health()).rejects.toBeInstanceOf(ApiError);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('does not retry a 4xx', async () => {
    const { client, fetchImpl } = setup([
      json(404, { error: { code: 'NOT_FOUND', message: 'x' } }),
    ]);
    await expect(client.health()).rejects.toMatchObject({ status: 404 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('never retries a POST without an idempotency key', async () => {
    const { client, fetchImpl } = setup([new Error('network down')]);
    await expect(client.request('/rides', { method: 'POST', body: {} })).rejects.toThrow(
      'network down',
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('retries a POST twice when it carries an idempotency key', async () => {
    const { client, fetchImpl } = setup([new Error('x'), json(502, {}), json(200, { ok: true })]);
    await expect(
      client.request('/rides', {
        method: 'POST',
        body: {},
        idempotencyKey: 'key-0123456789abcdef',
      }),
    ).resolves.toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });
});

describe('wallet and payout routes (Phase 6)', () => {
  it('call the paths the backend mounts, with the idempotency key on top-up', async () => {
    const { client, fetchImpl } = setup([
      json(200, { balancePaise: 0, transactions: [] }),
      json(201, { paymentId: 'p' }),
      json(200, { status: 'SUCCESS' }),
      json(200, []),
    ]);
    await client.wallet();
    await client.topupWallet(10_000, 'topup-0123456789abcdef');
    await client.payRideFromWallet('ride-1');
    await client.driverPayouts();
    const calls = fetchImpl.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(calls.map(([url, init]) => `${init.method ?? 'GET'} ${url}`)).toEqual([
      'GET http://api.test/api/v1/me/wallet',
      'POST http://api.test/api/v1/me/wallet/topup',
      'POST http://api.test/api/v1/rides/ride-1/pay-from-wallet',
      'GET http://api.test/api/v1/drivers/me/earnings/payouts',
    ]);
    const topupInit = (calls[1] as [string, RequestInit])[1];
    expect(new Headers(topupInit.headers).get('Idempotency-Key')).toBe('topup-0123456789abcdef');
    expect(JSON.parse(String(topupInit.body))).toEqual({ amountPaise: 10_000 });
  });
});

describe('history and rating routes (Phase 7)', () => {
  it('call the paths the backend mounts and escape the cursor', async () => {
    const page = { items: [], nextCursor: null };
    const { client, fetchImpl } = setup([
      json(200, page),
      json(200, page),
      json(200, page),
      json(200, { rating: null }),
      json(201, { score: 5 }),
    ]);
    await client.rideHistory();
    await client.rideHistory('a+b/c=');
    await client.driverTrips('x');
    await client.myRating('ride-1');
    await client.rateRide('ride-1', 5);
    const calls = fetchImpl.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(calls.map(([url, init]) => `${init.method ?? 'GET'} ${url}`)).toEqual([
      'GET http://api.test/api/v1/rides',
      'GET http://api.test/api/v1/rides?cursor=a%2Bb%2Fc%3D',
      'GET http://api.test/api/v1/drivers/me/trips?cursor=x',
      'GET http://api.test/api/v1/rides/ride-1/rating',
      'POST http://api.test/api/v1/rides/ride-1/rating',
    ]);
    expect(JSON.parse(String((calls[4] as [string, RequestInit])[1].body))).toEqual({ score: 5 });
  });
});

describe('notification routes (Phase 7)', () => {
  it('call the paths the backend mounts, per app', async () => {
    const page = { items: [], nextCursor: null, unreadCount: 0 };
    const { client, fetchImpl } = setup([
      json(200, page),
      json(200, page),
      json(200, { unreadCount: 0 }),
      json(200, { unreadCount: 0 }),
    ]);
    await client.notifications('CUSTOMER');
    await client.notifications('DRIVER', 'a+b=');
    await client.markNotificationsRead('DRIVER', ['n-1']);
    await client.markNotificationsRead('CUSTOMER');
    const calls = fetchImpl.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(calls.map(([url, init]) => `${init.method ?? 'GET'} ${url}`)).toEqual([
      'GET http://api.test/api/v1/me/notifications?app=CUSTOMER',
      'GET http://api.test/api/v1/me/notifications?app=DRIVER&cursor=a%2Bb%3D',
      'POST http://api.test/api/v1/me/notifications/read',
      'POST http://api.test/api/v1/me/notifications/read',
    ]);
    const bodies = calls.slice(2).map(([, init]) => JSON.parse(String(init.body)));
    expect(bodies).toEqual([{ app: 'DRIVER', ids: ['n-1'] }, { app: 'CUSTOMER' }]);
  });
});

describe('support routes (Phase 7)', () => {
  it('call the paths the backend mounts', async () => {
    const { client, fetchImpl } = setup([
      json(200, { items: [], nextCursor: null }),
      json(200, { id: 't-1', messages: [] }),
      json(201, { id: 't-2' }),
      json(201, { id: 'm-1' }),
    ]);
    await client.supportTickets('c/1');
    await client.supportTicket('t-1');
    await client.createSupportTicket({
      subject: 'Help',
      description: 'Something went wrong',
      rideId: 'r-1',
    });
    await client.replySupportTicket('t-1', 'Thanks');
    const calls = fetchImpl.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(calls.map(([url, init]) => `${init.method ?? 'GET'} ${url}`)).toEqual([
      'GET http://api.test/api/v1/support/tickets?cursor=c%2F1',
      'GET http://api.test/api/v1/support/tickets/t-1',
      'POST http://api.test/api/v1/support/tickets',
      'POST http://api.test/api/v1/support/tickets/t-1/messages',
    ]);
    expect(JSON.parse(String((calls[3] as [string, RequestInit])[1].body))).toEqual({
      body: 'Thanks',
    });
  });
});

describe('chat routes (Phase 7)', () => {
  it('call the paths the backend mounts and never retry a send', async () => {
    const { client, fetchImpl } = setup([
      json(200, { rideId: 'r-1', messages: [], canSend: true, readableUntil: null }),
      json(201, { photoKey: 'k' }),
      json(503, { error: { code: 'SERVICE_UNAVAILABLE', message: 'x' } }),
    ]);
    await client.rideChat('r-1');
    await client.chatPhotoUploadUrl('r-1', { contentType: 'image/jpeg', sizeBytes: 10 });
    await expect(client.sendChatMessage('r-1', { body: 'Hi' })).rejects.toMatchObject({
      status: 503,
    });
    const calls = fetchImpl.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(calls.map(([url, init]) => `${init.method ?? 'GET'} ${url}`)).toEqual([
      'GET http://api.test/api/v1/rides/r-1/chat',
      'POST http://api.test/api/v1/rides/r-1/chat/photo-upload-url',
      'POST http://api.test/api/v1/rides/r-1/chat/messages',
    ]);
  });
});
