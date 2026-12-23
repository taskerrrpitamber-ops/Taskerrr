import { describe, expect, it } from 'vitest';
import { indianPhoneSchema, lngLatSchema, paginationSchema } from './index.ts';

describe('validation', () => {
  it('normalises Indian mobile numbers', () => {
    expect(indianPhoneSchema.parse('98765 43210')).toBe('+919876543210');
    expect(indianPhoneSchema.parse('+91-98765-43210')).toBe('+919876543210');
    expect(indianPhoneSchema.safeParse('12345').success).toBe(false);
    expect(indianPhoneSchema.safeParse('5876543210').success).toBe(false);
  });

  it('rejects out-of-range coordinates', () => {
    expect(lngLatSchema.safeParse({ lng: 72.8777, lat: 19.076 }).success).toBe(true);
    expect(lngLatSchema.safeParse({ lng: 19.076, lat: 172.8777 }).success).toBe(false);
  });

  it('caps page size at 100', () => {
    expect(paginationSchema.safeParse({ limit: 101 }).success).toBe(false);
    expect(paginationSchema.parse({}).limit).toBe(20);
  });
});
