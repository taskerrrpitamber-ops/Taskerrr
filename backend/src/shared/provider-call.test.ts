import { describe, expect, it } from 'vitest';
import { AppError } from './errors.ts';
import { ProviderCaller, RetryableProviderError } from './provider-call.ts';

const limits = {
  attempts: 3,
  backoffMs: [1, 1, 1],
  timeoutMs: 50,
  breakerFailures: 5,
  breakerCooldownMs: 10_000,
};
const noWait = async () => {};

describe('outgoing provider calls (loop rules B4)', () => {
  it('retries retryable failures up to 3 times, then gives up with SERVICE_UNAVAILABLE', async () => {
    const caller = new ProviderCaller('test', limits, noWait);
    let calls = 0;
    const error = await caller
      .call(async () => {
        calls++;
        throw new RetryableProviderError('503');
      })
      .catch((e: unknown) => e);
    expect(calls).toBe(3);
    expect((error as AppError).code).toBe('SERVICE_UNAVAILABLE');
  });

  it('never retries a non-retryable error', async () => {
    const caller = new ProviderCaller('test', limits, noWait);
    let calls = 0;
    await expect(
      caller.call(async () => {
        calls++;
        throw new Error('400 bad request');
      }),
    ).rejects.toThrow('400');
    expect(calls).toBe(1);
  });

  it('times out a slow call and treats it as retryable', async () => {
    const caller = new ProviderCaller('test', limits, noWait);
    let calls = 0;
    const slow = (signal: AbortSignal) =>
      new Promise((_, reject) => {
        calls++;
        signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    await expect(caller.call(slow)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(calls).toBe(3);
  });

  it('opens the circuit after 5 failures in a row and fails fast', async () => {
    const caller = new ProviderCaller('test', limits, noWait);
    for (let i = 0; i < 2; i++)
      await caller
        .call(async () => {
          throw new RetryableProviderError('x');
        })
        .catch(() => undefined);
    let calls = 0;
    await expect(
      caller.call(async () => {
        calls++;
        return 'ok';
      }),
    ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(calls).toBe(0);
  });
});
