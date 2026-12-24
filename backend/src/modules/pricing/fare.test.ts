import { describe, expect, it } from 'vitest';
import { calculateFare, couponDiscount, roundToRupee } from './fare.ts';

// PDF p.7 illustrative bike rate: ₹20 base + ₹7/km + ₹1/min.
const bike = {
  baseFarePaise: 2000,
  perKmPaise: 700,
  perMinutePaise: 100,
  minimumFarePaise: 0,
  surgeBps: 10_000,
};

describe('fare calculation (AI rule R-71, plan §5.5)', () => {
  it("reproduces the PDF's ₹110 example: 10 km, 20 minutes on a bike", () => {
    const fare = calculateFare(bike, 10_000, 20 * 60);
    expect(fare).toMatchObject({
      distancePaise: 7000,
      timePaise: 2000,
      subtotalPaise: 11_000,
      farePaise: 11_000,
    });
  });

  it('applies surge to the subtotal, then the minimum fare', () => {
    expect(calculateFare({ ...bike, surgeBps: 15_000 }, 10_000, 1200).farePaise).toBe(16_500);
    expect(calculateFare({ ...bike, minimumFarePaise: 3000 }, 500, 60).farePaise).toBe(3000);
  });

  it('rounds half up to a whole rupee with integer maths only', () => {
    expect(roundToRupee(11_049)).toBe(11_000);
    expect(roundToRupee(11_050)).toBe(11_100);
    // Auto ₹1.50/min (150 paise) over 7 min 20 s → 1100 paise of time, no float drift.
    const auto = {
      baseFarePaise: 3000,
      perKmPaise: 1200,
      perMinutePaise: 150,
      minimumFarePaise: 0,
      surgeBps: 10_000,
    };
    const fare = calculateFare(auto, 3333, 440);
    expect(Number.isInteger(fare.farePaise)).toBe(true);
    expect(fare.farePaise % 100).toBe(0);
  });
});

describe('coupon discount', () => {
  const flat50 = {
    discountType: 'FLAT' as const,
    discountValue: 5000,
    maximumDiscountPaise: null,
    minimumRideAmountPaise: 10_000,
  };
  it('applies a flat discount above the minimum ride amount only', () => {
    expect(couponDiscount(flat50, 11_000)).toBe(5000);
    expect(couponDiscount(flat50, 9_900)).toBe(0);
  });
  it('caps a percentage discount and never exceeds the fare', () => {
    const tenPercentMax30 = {
      discountType: 'PERCENT' as const,
      discountValue: 1000,
      maximumDiscountPaise: 3000,
      minimumRideAmountPaise: 0,
    };
    expect(couponDiscount(tenPercentMax30, 11_000)).toBe(1100);
    expect(couponDiscount(tenPercentMax30, 90_000)).toBe(3000);
    expect(couponDiscount({ ...flat50, minimumRideAmountPaise: 0 }, 3000)).toBe(3000);
  });
  it('rounds the discount down to a whole rupee', () => {
    const fifteenPercent = {
      discountType: 'PERCENT' as const,
      discountValue: 1500,
      maximumDiscountPaise: null,
      minimumRideAmountPaise: 0,
    };
    expect(couponDiscount(fifteenPercent, 11_100)).toBe(1600); // 1665 → 1600
  });
});
