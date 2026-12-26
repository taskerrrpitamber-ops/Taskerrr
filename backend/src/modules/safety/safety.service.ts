import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import {
  DRIVER_ACTIVE_RIDE_STATUSES,
  type EmergencyContact,
  type ShareLink,
  type SharedTrip,
  type SosAlert,
  type SosStatus,
} from '@taskerrr/shared-types';
import { LIMITS } from '../../config/limits.ts';
import { dbOf } from '../../db/client.ts';
import { AppError } from '../../shared/errors.ts';
import { isUniqueViolation } from '../../shared/pg-errors.ts';
import { withTransaction } from '../../shared/transaction.ts';
import { recordAudit } from '../audit/audit.repository.ts';
import type { SmsProvider } from '../auth/sms.ts';
import type { TokenService } from '../auth/tokens.ts';
import { locationKey } from '../presence/keys.ts';
import { findRide } from '../rides/rides.repository.ts';
import { lockActiveUser } from '../users/users.repository.ts';
import type { RealtimePublisher } from '../../realtime/publisher.ts';

type ContactRow = { id: string; name: string; phone: string };

const ACTIVE = DRIVER_ACTIVE_RIDE_STATUSES as readonly string[];
const SHARE_VISIBLE = ['SEARCHING', ...ACTIVE];

type SosRow = {
  id: string;
  ride_id: string;
  raised_as: 'CUSTOMER' | 'DRIVER';
  raised_by_name: string | null;
  status: SosStatus;
  lng: number | null;
  lat: number | null;
  note: string | null;
  created_at: Date;
  resolution_note: string | null;
};

const SELECT_SOS = sql`
  SELECT s.id, s.ride_id, s.raised_as, u.full_name AS raised_by_name, s.status,
         ST_X(s.location::geometry) AS lng, ST_Y(s.location::geometry) AS lat, s.note, s.created_at, s.resolution_note
  FROM sos_events s JOIN users u ON u.id = s.raised_by`;

const toAlert = (r: SosRow): SosAlert => ({
  id: r.id,
  rideId: r.ride_id,
  raisedAs: r.raised_as,
  raisedByName: r.raised_by_name,
  status: r.status,
  location: r.lng === null || r.lat === null ? null : { lng: Number(r.lng), lat: Number(r.lat) },
  note: r.note,
  createdAt: new Date(r.created_at).toISOString(),
  resolutionNote: r.resolution_note,
});

export function createSafetyService(deps: {
  pool: Pool;
  redis: Redis;
  tokens: TokenService;
  sms: SmsProvider;
  publisher: RealtimePublisher;
  webUrl: string;
  log?: (msg: string, data: Record<string, unknown>) => void;
}) {
  const { pool, redis, tokens, sms, publisher, webUrl, log = () => {} } = deps;
  const db = dbOf(pool);

  function makeShareLink(rideId: string): ShareLink {
    const expiresAtSec = Math.floor(Date.now() / 1000) + LIMITS.safety.shareLinkMaxTtlSec;
    const token = tokens.signShareToken(rideId, expiresAtSec);
    return {
      url: `${webUrl}/track/${token}`,
      token,
      expiresAt: new Date(expiresAtSec * 1000).toISOString(),
    };
  }

  async function findSos(id: string): Promise<SosAlert | undefined> {
    const { rows } = await db.execute<SosRow>(sql`${SELECT_SOS} WHERE s.id = ${id}`);
    return rows[0] ? toAlert(rows[0]) : undefined;
  }

  return {
    // ---- emergency contacts (own only) ----
    async listContacts(userId: string): Promise<EmergencyContact[]> {
      const { rows } = await db.execute<ContactRow>(sql`
        SELECT id, name, phone FROM emergency_contacts WHERE user_id = ${userId} ORDER BY created_at`);
      return rows;
    },

    async addContact(
      userId: string,
      input: { name: string; phone: string },
    ): Promise<EmergencyContact> {
      try {
        return await withTransaction(pool, async (client) => {
          const tx = dbOf(client);
          if (!(await lockActiveUser(tx, userId)))
            throw new AppError('NOT_FOUND', 'Account not found'); // users first (B1)
          const { rows: count } = await tx.execute<{ n: number }>(
            sql`SELECT count(*)::int AS n FROM emergency_contacts WHERE user_id = ${userId}`,
          );
          if ((count[0]?.n ?? 0) >= LIMITS.safety.maxEmergencyContacts) {
            throw new AppError(
              'LIMIT_REACHED',
              `You can add up to ${LIMITS.safety.maxEmergencyContacts} emergency contacts`,
            );
          }
          const { rows } = await tx.execute<ContactRow>(sql`
            INSERT INTO emergency_contacts (user_id, name, phone) VALUES (${userId}, ${input.name}, ${input.phone})
            RETURNING id, name, phone`);
          return rows[0] as EmergencyContact;
        });
      } catch (error) {
        if (isUniqueViolation(error))
          throw new AppError('CONFLICT', 'This number is already one of your contacts');
        throw error;
      }
    },

    async deleteContact(userId: string, id: string): Promise<void> {
      const { rows } = await db.execute(
        sql`DELETE FROM emergency_contacts WHERE id = ${id} AND user_id = ${userId} RETURNING id`,
      );
      if (rows.length === 0) throw new AppError('NOT_FOUND', 'Not found');
    },

    // ---- share-trip link (customer, own active ride) ----
    async shareLink(userId: string, rideId: string): Promise<ShareLink> {
      const record = await findRide(db, rideId);
      if (!record || record.customerId !== userId) throw new AppError('NOT_FOUND', 'Not found');
      if (!SHARE_VISIBLE.includes(record.ride.status))
        throw new AppError('INVALID_STATE', 'Only an active ride can be shared');
      return makeShareLink(rideId);
    },

    /** Public, read-only. Stops working as soon as the ride ends (APP_PERMISSIONS.md §5). */
    async sharedTrip(token: string): Promise<SharedTrip> {
      const rideId = tokens.verifyShareToken(token);
      const record = rideId ? await findRide(db, rideId) : undefined;
      if (!record || !SHARE_VISIBLE.includes(record.ride.status))
        throw new AppError('NOT_FOUND', 'This trip link has ended');
      const here = record.driverId ? await redis.hgetall(locationKey(record.driverId)) : {};
      const d = record.ride.driver;
      return {
        status: record.ride.status,
        driverFirstName: d?.firstName ?? null,
        vehicle: d
          ? {
              typeName: d.vehicle.typeName,
              color: d.vehicle.color,
              model: d.vehicle.model,
              registrationNumber: d.vehicle.registrationNumber,
            }
          : null,
        driverLocation:
          here.lng && here.lat ? { lng: Number(here.lng), lat: Number(here.lat) } : null,
        dropAddress: record.ride.drop.address,
        updatedAt: new Date().toISOString(),
      };
    },

    /**
     * SOS (Q23). The ride's customer or assigned driver, during an active ride. Pressing again while one is open
     * returns the same alert and does not re-send texts (sos_events_one_open_per_person).
     */
    async raiseSos(
      userId: string,
      rideId: string,
      input: { lng?: number | undefined; lat?: number | undefined; note?: string | undefined },
    ) {
      const record = await findRide(db, rideId);
      const raisedAs =
        record?.customerId === userId
          ? 'CUSTOMER'
          : record?.driverUserId === userId
            ? 'DRIVER'
            : null;
      if (!record || !raisedAs) throw new AppError('NOT_FOUND', 'Not found');
      if (!ACTIVE.includes(record.ride.status))
        throw new AppError('INVALID_STATE', 'SOS is available during an active ride');

      let point =
        input.lng !== undefined && input.lat !== undefined
          ? { lng: input.lng, lat: input.lat }
          : null;
      if (!point && record.driverId) {
        const here = await redis.hgetall(locationKey(record.driverId));
        if (here.lng && here.lat) point = { lng: Number(here.lng), lat: Number(here.lat) };
      }
      const { rows } = await db.execute<{ id: string }>(sql`
        INSERT INTO sos_events (ride_id, raised_by, raised_as, location, note)
        VALUES (${rideId}, ${userId}, ${raisedAs},
                ${point ? sql`ST_SetSRID(ST_MakePoint(${point.lng}, ${point.lat}), 4326)::geography` : null}, ${input.note ?? null})
        ON CONFLICT (ride_id, raised_by) WHERE status <> 'RESOLVED' DO NOTHING
        RETURNING id`);
      const created = Boolean(rows[0]);
      const id =
        rows[0]?.id ??
        (
          await db.execute<{ id: string }>(
            sql`SELECT id FROM sos_events WHERE ride_id = ${rideId} AND raised_by = ${userId} AND status <> 'RESOLVED'`,
          )
        ).rows[0]?.id;
      const alert = id ? await findSos(id) : undefined;
      if (!alert) throw new AppError('INTERNAL', 'SOS not recorded');

      if (created) {
        // After commit, never failing the SOS itself (AI rule R-31).
        void (async () => {
          await publisher.publish('admin:ops', 'sos:raised', alert);
          log('SOS raised', { sosId: alert.id, rideId, raisedAs });
          const link = makeShareLink(rideId);
          const who = alert.raisedByName?.split(' ')[0] ?? 'Your contact';
          const message = `Taskerrr SOS: ${who} pressed the emergency button during a ride. Follow the ride: ${link.url}`;
          for (const contact of await this.listContacts(userId)) {
            await sms
              .sendSosAlert(contact.phone, message)
              .catch((err: unknown) => log('SOS text failed', { err: String(err) }));
          }
        })().catch((err: unknown) => log('SOS alerting failed', { err: String(err) }));
      }
      return { alert, created };
    },

    // ---- admin (APP_PERMISSIONS.md §5: receives and resolves; every change audited) ----
    async sosQueue(status: SosStatus): Promise<SosAlert[]> {
      const { rows } = await db.execute<SosRow>(
        sql`${SELECT_SOS} WHERE s.status = ${status} ORDER BY s.created_at LIMIT 100`,
      );
      return rows.map(toAlert);
    },

    async acknowledgeSos(adminId: string, id: string, requestId?: string): Promise<SosAlert> {
      await withTransaction(pool, async (client) => {
        const tx = dbOf(client);
        const { rows } = await tx.execute(sql`
          UPDATE sos_events SET status = 'ACKNOWLEDGED', acknowledged_by = ${adminId}, acknowledged_at = NOW()
          WHERE id = ${id} AND status = 'OPEN' RETURNING id`);
        if (rows.length === 0)
          throw new AppError('INVALID_STATE', 'Only open alerts can be acknowledged');
        await recordAudit(tx, {
          actorId: adminId,
          action: 'SOS_ACKNOWLEDGED',
          entityType: 'sos_event',
          entityId: id,
          requestId: requestId ?? null,
        });
      });
      return (await findSos(id)) as SosAlert;
    },

    async resolveSos(
      adminId: string,
      id: string,
      note: string,
      requestId?: string,
    ): Promise<SosAlert> {
      await withTransaction(pool, async (client) => {
        const tx = dbOf(client);
        const { rows } = await tx.execute(sql`
          UPDATE sos_events SET status = 'RESOLVED', resolved_by = ${adminId}, resolved_at = NOW(), resolution_note = ${note}
          WHERE id = ${id} AND status IN ('OPEN', 'ACKNOWLEDGED') RETURNING id`);
        if (rows.length === 0)
          throw new AppError('INVALID_STATE', 'This alert is already resolved');
        await recordAudit(tx, {
          actorId: adminId,
          action: 'SOS_RESOLVED',
          entityType: 'sos_event',
          entityId: id,
          reason: note,
          requestId: requestId ?? null,
        });
      });
      return (await findSos(id)) as SosAlert;
    },
  };
}

export type SafetyService = ReturnType<typeof createSafetyService>;
