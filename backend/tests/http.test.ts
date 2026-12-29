import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { makeTestApp, testLogger } from './helpers.ts';

const t = makeTestApp();
const { app, pool } = t;

afterAll(() => t.close());

describe('health and readiness', () => {
  it('GET /api/v1/health answers without touching dependencies', async () => {
    const res = await request(app).get('/api/v1/health').expect(200);
    expect(res.body).toMatchObject({ status: 'ok', service: 'taskerrr-backend' });
    expect(res.headers['x-request-id']).toBeTruthy();
  });

  it('GET /api/v1/ready reports Postgres and Redis up', async () => {
    const res = await request(app).get('/api/v1/ready').expect(200);
    expect(res.body).toEqual({ status: 'ready', checks: { postgres: 'up', redis: 'up' } });
  });

  it('GET /api/v1/ready returns 503 within the timeout when Redis is down', async () => {
    const deadRedis = new Redis('redis://127.0.0.1:1', {
      lazyConnect: true,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
    });
    const downApp = createApp({
      pool,
      redis: deadRedis,
      logger: testLogger,
      corsOrigins: [],
      tokens: t.tokens,
      sms: t.sms,
      storage: t.storage,
      maps: t.maps,
      publisher: t.publisher,
      gateway: t.gateway,
      notifications: t.notifications,
    });
    const started = Date.now();
    const res = await request(downApp).get('/api/v1/ready').expect(503);
    expect(res.body.checks).toEqual({ postgres: 'up', redis: 'down' });
    expect(Date.now() - started).toBeLessThan(3_000);
    deadRedis.disconnect();
  });
});

describe('error format (AI rule R-51)', () => {
  it('returns the standard error body for unknown routes', async () => {
    const res = await request(app).get('/api/v1/nope').expect(404);
    expect(res.body).toEqual({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
  });

  it('maps malformed JSON to 400 VALIDATION_FAILED', async () => {
    const res = await request(app)
      .post('/api/v1/health')
      .set('Content-Type', 'application/json')
      .send('{"broken":')
      .expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('keeps a well-formed incoming request id', async () => {
    const res = await request(app).get('/api/v1/health').set('X-Request-Id', 'abc12345-test');
    expect(res.headers['x-request-id']).toBe('abc12345-test');
  });
});
