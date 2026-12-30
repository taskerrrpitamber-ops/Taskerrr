import type { ServiceType } from './statuses.ts';
import type { VehicleType } from './drivers.ts';

// Phase 3 quote contracts (IMPLEMENTATION_PLAN.md §5.2 step 1, §5.5). All money in paise (AI rule R-20).

export interface FareBreakdown {
  baseFarePaise: number;
  distancePaise: number;
  timePaise: number;
  subtotalPaise: number;
  /** 10000 = 1.0x */
  surgeBps: number;
  minimumFarePaise: number;
  /** After surge, minimum fare and rounding to a whole rupee. */
  farePaise: number;
}

export interface QuoteOption {
  vehicleType: VehicleType;
  fare: FareBreakdown;
  discountPaise: number;
  totalPaise: number;
  /** Charged per minute of waiting at a stop after the free minutes (Q56). Same as the fare rule's time rate. */
  waitingPerMinutePaise: number;
}

export interface CouponResult {
  code: string;
  valid: boolean;
  /** Why it doesn't apply, in words the customer can read. */
  reason?: string;
}

export interface Quote {
  quoteId: string;
  expiresInSeconds: number;
  serviceType: ServiceType;
  distanceMeters: number;
  durationSeconds: number;
  options: QuoteOption[];
  coupon: CouponResult | null;
  /** Stops between pickup and drop (0–3, Q56). Distance and time cover the whole route through them. */
  stopCount: number;
  /** Free waiting per stop before the per-minute charge (Q56). */
  freeWaitingMinutesPerStop: number;
}
