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

describe('driver onboarding inputs', () => {
  it('normalises licence and registration numbers', async () => {
    const { licenceNumberSchema, registrationNumberSchema } = await import('./index.ts');
    expect(licenceNumberSchema.parse('mh01 20110012345')).toBe('MH0120110012345');
    expect(registrationNumberSchema.parse('mh 01 ab 1234')).toBe('MH01AB1234');
    expect(registrationNumberSchema.parse('22 BH 1234 AA')).toBe('22BH1234AA');
    expect(registrationNumberSchema.safeParse('HELLO').success).toBe(false);
  });

  it('requires a reason to reject', async () => {
    const { reviewSchema } = await import('./index.ts');
    expect(reviewSchema.safeParse({ decision: 'APPROVE' }).success).toBe(true);
    expect(reviewSchema.safeParse({ decision: 'REJECT' }).success).toBe(false);
    expect(reviewSchema.safeParse({ decision: 'REJECT', reason: 'Photo is blurry' }).success).toBe(
      true,
    );
  });
});
