import { describe, expect, it } from 'vitest';
import { DEFAULT_JOB_OPTIONS } from '../src/workers/queues.ts';

describe('BullMQ defaults (loop rules B4)', () => {
  it('caps attempts at 5 with exponential backoff and keeps failed jobs', () => {
    expect(DEFAULT_JOB_OPTIONS).toMatchObject({
      attempts: 5,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnFail: false,
    });
  });
});
