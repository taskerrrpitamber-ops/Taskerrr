import type { FareBreakdown } from '@taskerrr/shared-types';

export interface FareRule {
  baseFarePaise: number;
  perKmPaise: number;
  perMinutePaise: number;
  minimumFarePaise: number;
  /** 10000 = 1.0x */
  surgeBps: number;
}

/** Nearest whole rupee, half up (Q13 default). Integer maths only (AI rule R-20). */
export const roundToRupee = (paise: number) => Math.round(paise / 100) * 100;

/**
 * IMPLEMENTATION_PLAN.md §5.5. Money in paise, distance in metres, time in seconds.
 * PDF example: bike, 10 km, 20 min → 2000 + 7000 + 2000 = 11000 paise = ₹110.
 */
export function calculateFare(
  rule: FareRule,
  distanceMeters: number,
  durationSeconds: number,
): FareBreakdown {
  const distancePaise = Math.round((distanceMeters * rule.perKmPaise) / 1000);
  const timePaise = Math.round((durationSeconds * rule.perMinutePaise) / 60);
  const subtotalPaise = rule.baseFarePaise + distancePaise + timePaise;
  const surged = Math.round((subtotalPaise * rule.surgeBps) / 10_000);
  return {
    baseFarePaise: rule.baseFarePaise,
    distancePaise,
    timePaise,
    subtotalPaise,
    surgeBps: rule.surgeBps,
    minimumFarePaise: rule.minimumFarePaise,
    farePaise: roundToRupee(Math.max(rule.minimumFarePaise, surged)),
  };
}

export interface CouponTerms {
  discountType: 'FLAT' | 'PERCENT';
  /** FLAT: paise. PERCENT: basis points. */
  discountValue: number;
  maximumDiscountPaise: number | null;
  minimumRideAmountPaise: number;
}

/**
 * Discount applies after surge and minimum fare (plan §5.5). It is rounded down to a whole rupee so the
 * total stays in whole rupees, and it never exceeds the fare.
 */
export function couponDiscount(terms: CouponTerms, farePaise: number): number {
  if (farePaise < terms.minimumRideAmountPaise) return 0;
  const raw =
    terms.discountType === 'FLAT'
      ? terms.discountValue
      : Math.round((farePaise * terms.discountValue) / 10_000);
  const capped = Math.min(raw, terms.maximumDiscountPaise ?? Number.MAX_SAFE_INTEGER, farePaise);
  return Math.floor(capped / 100) * 100;
}
