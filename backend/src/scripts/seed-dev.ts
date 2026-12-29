// Development data only: `pnpm --filter @taskerrr/backend seed:dev`. Safe to run repeatedly.
// The zone is a rough box around Mumbai and the fares are the PDF's illustrative numbers (p.7):
// both are PLACEHOLDERS until real zones (Phase 8) and checked Maharashtra fares (Q62) exist.
import { sql } from 'drizzle-orm';
import { loadDotEnvIfPresent, loadEnv } from '../config/env.ts';
import { createPool } from '../config/postgres.ts';
import { dbOf } from '../db/client.ts';
import { withTransaction } from '../shared/transaction.ts';

loadDotEnvIfPresent();
const env = loadEnv();
if (env.NODE_ENV !== 'development') {
  console.error('seed:dev only runs with NODE_ENV=development');
  process.exit(1);
}

const FARES: Record<string, { base: number; perKm: number; perMin: number }> = {
  BIKE: { base: 2000, perKm: 700, perMin: 100 },
  AUTO: { base: 3000, perKm: 1200, perMin: 150 },
  MINI_CAB: { base: 5000, perKm: 1500, perMin: 200 },
  // Royal placeholder (Q84): the owner sets real Royal fares per zone.
  ROYAL: { base: 15000, perKm: 3500, perMin: 400 },
};

const pool = createPool(env.DATABASE_URL, 'worker');
try {
  await withTransaction(pool, async (client) => {
    const db = dbOf(client);
    const { rows } = await db.execute<{ id: string }>(sql`
      INSERT INTO service_areas (name, city, boundary)
      VALUES ('Mumbai (dev placeholder)', 'Mumbai',
              ST_GeogFromText('MULTIPOLYGON(((72.77 18.89, 73.05 18.89, 73.05 19.30, 72.77 19.30, 72.77 18.89)))'))
      ON CONFLICT (name) DO UPDATE SET updated_at = NOW()
      RETURNING id`);
    const areaId = (rows[0] as { id: string }).id;
    for (const [code, f] of Object.entries(FARES)) {
      await db.execute(sql`
        INSERT INTO fare_rules (service_area_id, vehicle_type_id, base_fare_paise, per_km_paise, per_minute_paise, minimum_fare_paise)
        SELECT ${areaId}, id, ${f.base}, ${f.perKm}, ${f.perMin}, 0 FROM vehicle_types WHERE code = ${code}
        ON CONFLICT (service_area_id, vehicle_type_id, service_type) WHERE is_active DO NOTHING`);
    }
    await db.execute(sql`
      INSERT INTO coupons (code, description, discount_type, discount_value, minimum_ride_amount_paise, per_user_limit, valid_from, valid_until)
      VALUES ('DEVWELCOME50', 'Dev only: ₹50 off rides of ₹100 or more', 'FLAT', 5000, 10000, 1, NOW(), NOW() + INTERVAL '1 year')
      ON CONFLICT (code) DO NOTHING`);
  });
  console.log(
    'Seeded: Mumbai placeholder zone, PDF example fares for Bike/Auto/Mini cab, a Royal placeholder fare, coupon DEVWELCOME50.',
  );
} finally {
  await pool.end();
}
