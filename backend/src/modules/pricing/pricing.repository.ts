import { and, count, eq, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import { couponRedemptions, coupons } from '../../db/schema.ts';

/** The smallest active zone containing the point wins, so special zones can sit inside a city zone. */
export async function findServiceAreaAt(
  db: Db,
  lng: number,
  lat: number,
): Promise<{ id: string; name: string } | undefined> {
  const { rows } = await db.execute<{ id: string; name: string }>(sql`
    SELECT id, name FROM service_areas
    WHERE is_active AND ST_Covers(boundary, ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography)
    -- Tie-break so overlapping zones of equal size always resolve the same way (oldest first).
    ORDER BY ST_Area(boundary) ASC, created_at ASC, id ASC
    LIMIT 1`);
  return rows[0];
}

export interface ActiveFareRule {
  fareRuleId: string;
  vehicleTypeId: string;
  code: string;
  name: string;
  capacity: number;
  baseFarePaise: number;
  perKmPaise: number;
  perMinutePaise: number;
  minimumFarePaise: number;
  surgeBps: number;
}

/** Active rules for active vehicle types in a zone, cheapest type first. */
export async function activeFareRules(
  db: Db,
  serviceAreaId: string,
  serviceType: string,
): Promise<ActiveFareRule[]> {
  const { rows } = await db.execute<{
    fare_rule_id: string;
    vehicle_type_id: string;
    code: string;
    name: string;
    capacity: number;
    base_fare_paise: string;
    per_km_paise: string;
    per_minute_paise: string;
    minimum_fare_paise: string;
    surge_bps: number;
  }>(sql`
    SELECT fr.id AS fare_rule_id, vt.id AS vehicle_type_id, vt.code, vt.name, vt.capacity,
           fr.base_fare_paise, fr.per_km_paise, fr.per_minute_paise, fr.minimum_fare_paise, fr.surge_bps
    FROM fare_rules fr JOIN vehicle_types vt ON vt.id = fr.vehicle_type_id
    WHERE fr.service_area_id = ${serviceAreaId} AND fr.service_type = ${serviceType}
      AND fr.is_active AND vt.is_active
    ORDER BY vt.capacity, vt.name`);
  // BIGINT arrives as a string from pg; paise values are far below 2^53.
  return rows.map((r) => ({
    fareRuleId: r.fare_rule_id,
    vehicleTypeId: r.vehicle_type_id,
    code: r.code,
    name: r.name,
    capacity: r.capacity,
    baseFarePaise: Number(r.base_fare_paise),
    perKmPaise: Number(r.per_km_paise),
    perMinutePaise: Number(r.per_minute_paise),
    minimumFarePaise: Number(r.minimum_fare_paise),
    surgeBps: r.surge_bps,
  }));
}

export interface CouponRow {
  id: string;
  code: string;
  discountType: 'FLAT' | 'PERCENT';
  discountValue: number;
  maximumDiscountPaise: number | null;
  minimumRideAmountPaise: number;
  usageLimit: number | null;
  usedCount: number;
  perUserLimit: number;
  isActive: boolean;
  isWithinWindow: boolean;
}

export async function findCoupon(db: Db, code: string): Promise<CouponRow | undefined> {
  const [row] = await db
    .select({
      id: coupons.id,
      code: coupons.code,
      discountType: coupons.discountType,
      discountValue: coupons.discountValue,
      maximumDiscountPaise: coupons.maximumDiscountPaise,
      minimumRideAmountPaise: coupons.minimumRideAmountPaise,
      usageLimit: coupons.usageLimit,
      usedCount: coupons.usedCount,
      perUserLimit: coupons.perUserLimit,
      isActive: coupons.isActive,
      isWithinWindow: sql<boolean>`NOW() >= ${coupons.validFrom} AND NOW() < ${coupons.validUntil}`,
    })
    .from(coupons)
    .where(eq(coupons.code, code));
  return row as CouponRow | undefined;
}

export async function countRedemptionsByUser(
  db: Db,
  couponId: string,
  userId: string,
): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(couponRedemptions)
    .where(and(eq(couponRedemptions.couponId, couponId), eq(couponRedemptions.userId, userId)));
  return row?.n ?? 0;
}
