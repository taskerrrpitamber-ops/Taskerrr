// Owner-run: give ADMIN to a phone number, e.g.
//   pnpm --filter @taskerrr/backend grant-admin -- --phone 98XXXXXXXX
import { indianPhoneSchema } from '@taskerrr/validation';
import { loadDotEnvIfPresent, loadEnv } from '../config/env.ts';
import { createPool } from '../config/postgres.ts';
import { dbOf } from '../db/client.ts';
import { grantRole } from '../modules/auth/roles.repository.ts';
import { upsertVerifiedUserByPhone } from '../modules/users/users.repository.ts';
import { withTransaction } from '../shared/transaction.ts';

loadDotEnvIfPresent();
const env = loadEnv();
const index = process.argv.indexOf('--phone');
const parsed = indianPhoneSchema.safeParse(index === -1 ? undefined : process.argv[index + 1]);
if (!parsed.success) {
  console.error('Usage: grant-admin --phone <Indian mobile number>');
  process.exit(1);
}
const phone = parsed.data;
const pool = createPool(env.DATABASE_URL, 'worker');
try {
  await withTransaction(pool, async (client) => {
    const db = dbOf(client);
    const { user } = await upsertVerifiedUserByPhone(db, phone);
    await grantRole(db, user.id, 'CUSTOMER');
    await grantRole(db, user.id, 'ADMIN');
  });
  console.log(
    `ADMIN granted to ••••${phone.slice(-4)}. The role applies from the next login or token refresh.`,
  );
} finally {
  await pool.end();
}
