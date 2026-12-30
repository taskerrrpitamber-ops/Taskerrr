import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import type { CouponResult, Quote, QuoteOption, ServiceType } from '@taskerrr/shared-types';
import type { LngLat } from '@taskerrr/validation';
import { LIMITS } from '../../config/limits.ts';
import { dbOf } from '../../db/client.ts';
import { AppError } from '../../shared/errors.ts';
import { consumeRateLimit } from '../../shared/rate-limit.ts';
import type { MapsProvider, RouteEstimate } from '../maps/maps.ts';
import { calculateFare, couponDiscount } from './fare.ts';
import * as repo from './pricing.repository.ts';

/** What Phase 4 booking reads back. Never trusted from the client (AI rule R-21). */
export interface StoredQuote extends Quote {
  userId: string;
  serviceAreaId: string;
  pickup: LngLat;
  drop: LngLat;
  /** Stops between pickup and drop, in order (Q56). */
  stops: QuoteStop[];
  couponId: string | null;
  /** Fare rule id per vehicle type id, so the ride records exactly which rule priced it. */
  fareRuleIds: Record<string, string>;
  createdAt: string;
}

export interface QuoteStop extends LngLat {
  address?: string | undefined;
}

const quoteKey = (id: string) => `quote:${id}`;

export function createQuotesService({
  pool,
  redis,
  maps,
}: {
  pool: Pool;
  redis: Redis;
  maps: MapsProvider;
}) {
  const db = dbOf(pool);

  async function checkCoupon(code: string, userId: string) {
    const coupon = await repo.findCoupon(db, code);
    const invalid = (reason: string) => ({
      result: { code, valid: false, reason } satisfies CouponResult,
      coupon: null,
    });
    if (!coupon || !coupon.isActive) return invalid('This code does not exist');
    if (!coupon.isWithinWindow) return invalid('This code is not valid right now');
    if (coupon.usageLimit !== null && coupon.usedCount >= coupon.usageLimit)
      return invalid('This code has been fully used');
    if ((await repo.countRedemptionsByUser(db, coupon.id, userId)) >= coupon.perUserLimit) {
      return invalid('You have already used this code');
    }
    return { result: { code, valid: true } satisfies CouponResult, coupon };
  }

  return {
    async createQuote(
      userId: string,
      input: {
        pickup: LngLat;
        drop: LngLat;
        stops?: QuoteStop[] | undefined;
        couponCode?: string | undefined;
      },
      serviceType: ServiceType = 'RIDE',
    ): Promise<Quote> {
      const { perUserPerMinute } = LIMITS.quotes;
      await consumeRateLimit(redis, `rate:quote:${userId}`, perUserPerMinute, 60);

      const area = await repo.findServiceAreaAt(db, input.pickup.lng, input.pickup.lat);
      if (!area)
        throw new AppError(
          'OUT_OF_SERVICE_AREA',
          'Taskerrr is not available at this pickup point yet',
        );
      if (!(await repo.findServiceAreaAt(db, input.drop.lng, input.drop.lat))) {
        throw new AppError('OUT_OF_SERVICE_AREA', 'This drop point is outside the area we serve');
      }
      const stops = input.stops ?? [];
      for (const [i, stop] of stops.entries()) {
        if (!(await repo.findServiceAreaAt(db, stop.lng, stop.lat)))
          throw new AppError('OUT_OF_SERVICE_AREA', `Stop ${i + 1} is outside the area we serve`, {
            stop: i + 1,
          });
      }
      const rules = await repo.activeFareRules(db, area.id, serviceType);
      if (rules.length === 0)
        throw new AppError('OUT_OF_SERVICE_AREA', 'No vehicles are available in this area yet');

      // One leg per pair of points, in order (at most 4 legs with 3 stops): the fare covers the whole route.
      const points = [input.pickup, ...stops, input.drop];
      const route: RouteEstimate = { distanceMeters: 0, durationSeconds: 0 };
      for (let i = 1; i < points.length; i++) {
        const leg = await maps.route(points[i - 1] as LngLat, points[i] as LngLat);
        route.distanceMeters += leg.distanceMeters;
        route.durationSeconds += leg.durationSeconds;
      }
      const coupon = input.couponCode ? await checkCoupon(input.couponCode, userId) : null;

      let couponResult = coupon?.result ?? null;
      const options: QuoteOption[] = rules.map((rule) => {
        const fare = calculateFare(rule, route.distanceMeters, route.durationSeconds);
        const discountPaise = coupon?.coupon ? couponDiscount(coupon.coupon, fare.farePaise) : 0;
        return {
          vehicleType: {
            id: rule.vehicleTypeId,
            code: rule.code,
            name: rule.name,
            capacity: rule.capacity,
            isActive: true,
          },
          fare,
          discountPaise,
          totalPaise: fare.farePaise - discountPaise,
          waitingPerMinutePaise: rule.perMinutePaise,
        };
      });
      if (coupon?.coupon && options.every((o) => o.discountPaise === 0)) {
        couponResult = {
          code: coupon.coupon.code,
          valid: false,
          reason: 'The ride amount is below this code’s minimum',
        };
      }

      const quote: Quote = {
        quoteId: randomUUID(),
        expiresInSeconds: LIMITS.quotes.ttlSec,
        serviceType,
        distanceMeters: route.distanceMeters,
        durationSeconds: route.durationSeconds,
        options,
        coupon: couponResult,
        stopCount: stops.length,
        freeWaitingMinutesPerStop: LIMITS.stops.freeWaitingSec / 60,
      };
      const stored: StoredQuote = {
        ...quote,
        userId,
        serviceAreaId: area.id,
        pickup: input.pickup,
        drop: input.drop,
        stops: stops.map((s) => ({ lng: s.lng, lat: s.lat, address: s.address })),
        couponId: couponResult?.valid && coupon?.coupon ? coupon.coupon.id : null,
        fareRuleIds: Object.fromEntries(rules.map((r) => [r.vehicleTypeId, r.fareRuleId])),
        createdAt: new Date().toISOString(),
      };
      await redis.set(quoteKey(quote.quoteId), JSON.stringify(stored), 'EX', LIMITS.quotes.ttlSec);
      return quote;
    },

    /** Only the customer who asked for the quote can read it; anyone else gets 404 (AI rule R-41). */
    async getStoredQuote(userId: string, quoteId: string): Promise<StoredQuote> {
      const raw = await redis.get(quoteKey(quoteId));
      const stored = raw ? (JSON.parse(raw) as StoredQuote) : null;
      if (!stored || stored.userId !== userId)
        throw new AppError('NOT_FOUND', 'This quote has expired. Please check the fare again.');
      return { ...stored, expiresInSeconds: Math.max(0, await redis.ttl(quoteKey(quoteId))) };
    },
  };
}

export type QuotesService = ReturnType<typeof createQuotesService>;
