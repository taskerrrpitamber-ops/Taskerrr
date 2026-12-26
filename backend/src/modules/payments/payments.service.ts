import { sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import type {
  CheckoutOrder,
  DriverEarnings,
  PaymentStatus,
  RidePayment,
} from '@taskerrr/shared-types';
import { LIMITS } from '../../config/limits.ts';
import { dbOf, type Db } from '../../db/client.ts';
import { AppError } from '../../shared/errors.ts';
import { isUniqueViolation, pgConstraint } from '../../shared/pg-errors.ts';
import { withTransaction } from '../../shared/transaction.ts';
import { findDriverForDispatch } from '../drivers/drivers.repository.ts';
import { findRide } from '../rides/rides.repository.ts';
import type { RealtimePublisher } from '../../realtime/publisher.ts';
import type { PaymentGateway, WebhookEvent } from './gateway.ts';

type PaymentRow = {
  id: string;
  ride_id: string | null;
  amount_paise: string;
  payment_method: string;
  payment_status: PaymentStatus;
  gateway_order_id: string | null;
  paid_at: Date | null;
};

/** Earnings row for a completed ride, written in the same transaction as COMPLETED (D-055: on the full fare). */
export async function recordEarnings(
  tx: Db,
  input: { rideId: string; driverId: string; grossFarePaise: number; commissionBps: number },
) {
  const commission = Math.round((input.grossFarePaise * input.commissionBps) / 10_000);
  await tx.execute(sql`
    INSERT INTO driver_earnings (ride_id, driver_id, gross_fare_paise, commission_bps, commission_paise, net_earning_paise)
    VALUES (${input.rideId}, ${input.driverId}, ${input.grossFarePaise}, ${input.commissionBps}, ${commission}, ${input.grossFarePaise - commission})
    ON CONFLICT (ride_id) DO NOTHING`);
}

/** Q21 default: a completed online ride that isn't paid blocks the next booking. Cash rides are the driver's to confirm. */
export async function unpaidRideOf(db: Db, customerId: string): Promise<string | null> {
  const { rows } = await db.execute<{ id: string }>(sql`
    SELECT r.id FROM rides r
    WHERE r.customer_id = ${customerId} AND r.ride_status = 'COMPLETED' AND r.payment_method IN ('UPI', 'CARD')
      AND COALESCE(r.final_fare_paise, r.estimated_fare_paise) - r.discount_paise > 0
      AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.ride_id = r.id AND p.payment_status IN ('SUCCESS', 'REFUNDED', 'PARTIALLY_REFUNDED'))
    ORDER BY r.completed_at LIMIT 1`);
  return rows[0]?.id ?? null;
}

export function createPaymentsService(deps: {
  pool: Pool;
  gateway: PaymentGateway;
  publisher: RealtimePublisher;
}) {
  const { pool, gateway, publisher } = deps;
  const db = dbOf(pool);

  async function paymentOfRide(rideId: string): Promise<PaymentRow | undefined> {
    const { rows } = await db.execute<PaymentRow>(sql`
      SELECT id, ride_id, amount_paise, payment_method, payment_status, gateway_order_id, paid_at FROM payments
      WHERE ride_id = ${rideId} AND purpose = 'RIDE_FARE'
      ORDER BY (payment_status IN ('SUCCESS', 'REFUNDED', 'PARTIALLY_REFUNDED')) DESC, (payment_status = 'PENDING') DESC, created_at DESC
      LIMIT 1`);
    return rows[0];
  }

  async function notify(rideId: string, status: string) {
    const record = await findRide(db, rideId);
    if (!record) return;
    await publisher.publish(`user:${record.customerId}`, 'payment:updated', { rideId, status });
    if (record.driverId)
      await publisher.publish(`driver:${record.driverId}`, 'payment:updated', { rideId, status });
  }

  /** The one place a gateway result is applied: conditional on PENDING, amount checked (no double effects, B5). */
  async function applyGatewayResult(tx: Db, event: WebhookEvent): Promise<string | null> {
    if (!event.gatewayOrderId || event.type === 'IGNORED') return null;
    const { rows } = await tx.execute<{
      id: string;
      ride_id: string | null;
      amount_paise: string;
    }>(sql`
      SELECT id, ride_id, amount_paise FROM payments WHERE gateway_order_id = ${event.gatewayOrderId} AND payment_status = 'PENDING' FOR UPDATE`);
    const payment = rows[0];
    if (!payment) return null;
    if (
      event.type === 'PAID' &&
      event.amountPaise !== null &&
      event.amountPaise !== Number(payment.amount_paise)
    ) {
      await tx.execute(
        sql`UPDATE payments SET payment_status = 'NEEDS_REVIEW', failure_reason = 'Amount mismatch', updated_at = NOW() WHERE id = ${payment.id}`,
      );
      return payment.ride_id;
    }
    await tx.execute(sql`
      UPDATE payments SET payment_status = ${event.type === 'PAID' ? 'SUCCESS' : 'FAILED'},
        gateway_payment_id = COALESCE(${event.gatewayPaymentId}, gateway_payment_id),
        paid_at = ${event.type === 'PAID' ? sql`NOW()` : null}, updated_at = NOW()
      WHERE id = ${payment.id}`);
    return payment.ride_id;
  }

  return {
    async ridePayment(userId: string, rideId: string): Promise<RidePayment> {
      const record = await findRide(db, rideId);
      const allowed = record && (record.customerId === userId || record.driverUserId === userId);
      if (!record || !allowed) throw new AppError('NOT_FOUND', 'Not found');
      const p = await paymentOfRide(rideId);
      return {
        rideId,
        amountPaise: record.ride.totalPaise,
        method: record.ride.paymentMethod,
        status: p && p.payment_status !== 'FAILED' ? p.payment_status : 'UNPAID',
        paidAt: p?.paid_at ? new Date(p.paid_at).toISOString() : null,
      };
    },

    /**
     * Customer pays a completed ride online (UPI or card). Idempotent: a waiting attempt is returned again.
     * The gateway call happens outside any transaction (AI rule R-31).
     */
    async payRide(
      userId: string,
      rideId: string,
      method: 'UPI' | 'CARD',
      clientKey: string,
    ): Promise<CheckoutOrder> {
      const record = await findRide(db, rideId);
      if (!record || record.customerId !== userId) throw new AppError('NOT_FOUND', 'Not found');
      if (record.ride.status !== 'COMPLETED')
        throw new AppError('INVALID_STATE', 'Rides are paid after they are completed');
      const amountPaise = record.ride.totalPaise;
      if (amountPaise <= 0) throw new AppError('INVALID_STATE', 'Nothing to pay for this ride');

      const existing = await paymentOfRide(rideId);
      if (
        existing &&
        ['SUCCESS', 'REFUNDED', 'PARTIALLY_REFUNDED'].includes(existing.payment_status)
      ) {
        throw new AppError('ALREADY_PAID', 'This ride is already paid');
      }
      if (existing?.payment_status === 'PENDING' && existing.gateway_order_id) {
        return {
          paymentId: existing.id,
          gateway: gateway.name,
          gatewayOrderId: existing.gateway_order_id,
          amountPaise: Number(existing.amount_paise),
          currency: 'INR',
          keyId: gateway.publicKeyId,
        };
      }

      let paymentId: string;
      try {
        const { rows } = await db.execute<{ id: string }>(sql`
          INSERT INTO payments (ride_id, user_id, purpose, amount_paise, payment_method, gateway_name, idempotency_key)
          VALUES (${rideId}, ${userId}, 'RIDE_FARE', ${amountPaise}, ${method}, ${gateway.name}, ${`fare:${rideId}:${clientKey}`})
          RETURNING id`);
        paymentId = (rows[0] as { id: string }).id;
      } catch (error) {
        if (
          isUniqueViolation(error) &&
          ['payments_one_pending_per_ride', 'payments_idempotency_key_key'].includes(
            pgConstraint(error) ?? '',
          )
        ) {
          throw new AppError(
            'CONFLICT',
            'A payment for this ride is already being set up, please try again in a moment',
          );
        }
        throw error;
      }
      try {
        const { orderId } = await gateway.createOrder({ amountPaise, receipt: paymentId });
        await db.execute(
          sql`UPDATE payments SET gateway_order_id = ${orderId}, updated_at = NOW() WHERE id = ${paymentId}`,
        );
        return {
          paymentId,
          gateway: gateway.name,
          gatewayOrderId: orderId,
          amountPaise,
          currency: 'INR',
          keyId: gateway.publicKeyId,
        };
      } catch (error) {
        await db.execute(
          sql`UPDATE payments SET payment_status = 'FAILED', failure_reason = 'Could not create gateway order', updated_at = NOW() WHERE id = ${paymentId}`,
        );
        throw error;
      }
    },

    /** Driver confirms cash for a completed cash ride. Safe to tap twice (unique idempotency key). */
    async confirmCash(userId: string, rideId: string): Promise<RidePayment> {
      const driver = await findDriverForDispatch(db, userId);
      const record = await findRide(db, rideId);
      if (!driver || !record || record.driverId !== driver.id)
        throw new AppError('NOT_FOUND', 'Not found');
      if (record.ride.status !== 'COMPLETED')
        throw new AppError('INVALID_STATE', 'Confirm cash after ending the trip');
      if (record.ride.paymentMethod !== 'CASH')
        throw new AppError('INVALID_STATE', 'This ride is paid online');
      const amount = record.ride.totalPaise;
      if (amount <= 0)
        throw new AppError('INVALID_STATE', 'Nothing to collect: the coupon covered this ride');
      try {
        await withTransaction(pool, async (client) => {
          const tx = dbOf(client);
          const { rows } = await tx.execute<{ id: string }>(sql`
            INSERT INTO payments (ride_id, user_id, purpose, amount_paise, payment_method, payment_status, idempotency_key, paid_at)
            VALUES (${rideId}, ${record.customerId}, 'RIDE_FARE', ${amount}, 'CASH', 'SUCCESS', ${`cash:${rideId}`}, NOW())
            ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`);
          if (rows[0])
            await tx.execute(
              sql`UPDATE driver_earnings SET cash_collected_paise = ${amount} WHERE ride_id = ${rideId}`,
            );
        });
      } catch (error) {
        // Paid online meanwhile: the customer's online payment stands; nothing to collect.
        if (isUniqueViolation(error) && pgConstraint(error) === 'payments_one_success_per_ride')
          throw new AppError('ALREADY_PAID', 'This ride was already paid online');
        throw error;
      }
      void notify(rideId, 'SUCCESS');
      return this.ridePayment(userId, rideId);
    },

    /** The app's checkout result: a valid gateway signature is proof of payment (the webhook confirms again later). */
    async verifyCheckout(
      userId: string,
      paymentId: string,
      gatewayPaymentId: string,
      signature: string,
    ): Promise<RidePayment> {
      const { rows } = await db.execute<{
        user_id: string;
        ride_id: string | null;
        gateway_order_id: string | null;
        amount_paise: string;
      }>(sql`
        SELECT user_id, ride_id, gateway_order_id, amount_paise FROM payments WHERE id = ${paymentId}`);
      const p = rows[0];
      if (!p || p.user_id !== userId || !p.gateway_order_id || !p.ride_id)
        throw new AppError('NOT_FOUND', 'Not found');
      if (
        !gateway.verifyCheckout({
          orderId: p.gateway_order_id,
          paymentId: gatewayPaymentId,
          signature,
        })
      ) {
        throw new AppError('VALIDATION_FAILED', 'The payment could not be verified');
      }
      const orderId = p.gateway_order_id;
      await withTransaction(pool, (client) =>
        applyGatewayResult(dbOf(client), {
          eventId: `checkout:${gatewayPaymentId}`,
          type: 'PAID',
          gatewayOrderId: orderId,
          gatewayPaymentId,
          amountPaise: Number(p.amount_paise),
          raw: null,
        }),
      );
      void notify(p.ride_id, 'SUCCESS');
      return this.ridePayment(userId, p.ride_id);
    },

    /**
     * Gateway webhook. Signature first (AI rule R-46), then insert the event; a repeated event id changes nothing
     * (loop rules B5). Returns false for a bad signature (the route answers 400).
     */
    async handleWebhook(
      rawBody: Buffer,
      headers: Record<string, string | string[] | undefined>,
    ): Promise<boolean> {
      const event = gateway.parseWebhook(rawBody, headers);
      if (!event) return false;
      const rideId = await withTransaction(pool, async (client) => {
        const tx = dbOf(client);
        const { rows } = await tx.execute(sql`
          INSERT INTO payment_events (gateway, gateway_event_id, event_type, payload)
          VALUES (${gateway.name}, ${event.eventId}, ${event.type}, ${JSON.stringify(event.raw ?? {})}::jsonb)
          ON CONFLICT (gateway, gateway_event_id) DO NOTHING RETURNING id`);
        if (rows.length === 0) return null; // seen before
        return applyGatewayResult(tx, event);
      });
      if (rideId) void notify(rideId, event.type === 'PAID' ? 'SUCCESS' : 'FAILED');
      return true;
    },

    /**
     * Every minute (worker). PENDING online payments are re-checked with the gateway at 5, 15 and 60 minutes; still
     * pending after that → NEEDS_REVIEW for an admin (loop rules B4). Orphans (no order created) fail after 5 min.
     */
    async reconcile(): Promise<{ checked: number; settled: number; review: number }> {
      const { reconcileAfterMin, reconcileBatch, orphanAfterMin } = LIMITS.payments;
      await db.execute(sql`
        UPDATE payments SET payment_status = 'FAILED', failure_reason = 'Gateway order was never created', updated_at = NOW()
        WHERE payment_status = 'PENDING' AND gateway_order_id IS NULL AND payment_method IN ('UPI', 'CARD')
          AND created_at < NOW() - make_interval(mins => ${orphanAfterMin})`);
      const schedule = sql`(ARRAY[${sql.join(
        reconcileAfterMin.map((m) => sql`${m}`),
        sql`, `,
      )}]::int[])[reconcile_attempts + 1]`;
      const { rows } = await db.execute<{
        id: string;
        gateway_order_id: string;
        reconcile_attempts: number;
        amount_paise: string;
      }>(sql`
        SELECT id, gateway_order_id, reconcile_attempts, amount_paise FROM payments
        WHERE payment_status = 'PENDING' AND gateway_order_id IS NOT NULL AND reconcile_attempts < ${reconcileAfterMin.length}
          AND created_at < NOW() - make_interval(mins => ${schedule})
        ORDER BY created_at LIMIT ${reconcileBatch}`);
      let settled = 0;
      let review = 0;
      for (const p of rows) {
        const status = await gateway
          .fetchOrderStatus(p.gateway_order_id)
          .catch(() => 'PENDING' as const);
        if (status !== 'PENDING') {
          const rideId = await withTransaction(pool, async (client) => {
            const tx = dbOf(client);
            await tx.execute(sql`
              INSERT INTO payment_events (gateway, gateway_event_id, event_type, payload)
              VALUES (${gateway.name}, ${`reconcile:${p.id}`}, ${status}, '{"source":"reconciliation"}'::jsonb)
              ON CONFLICT (gateway, gateway_event_id) DO NOTHING`);
            return applyGatewayResult(tx, {
              eventId: `reconcile:${p.id}`,
              type: status,
              gatewayOrderId: p.gateway_order_id,
              gatewayPaymentId: null,
              amountPaise: Number(p.amount_paise),
              raw: null,
            });
          });
          settled++;
          if (rideId) void notify(rideId, status === 'PAID' ? 'SUCCESS' : 'FAILED');
          continue;
        }
        const last = p.reconcile_attempts + 1 >= reconcileAfterMin.length;
        await db.execute(sql`
          UPDATE payments SET reconcile_attempts = reconcile_attempts + 1,
            payment_status = ${last ? 'NEEDS_REVIEW' : 'PENDING'}, updated_at = NOW()
          WHERE id = ${p.id} AND payment_status = 'PENDING'`);
        if (last) review++;
      }
      return { checked: rows.length, settled, review };
    },

    async driverEarnings(userId: string): Promise<DriverEarnings> {
      const driver = await findDriverForDispatch(db, userId);
      if (!driver) throw new AppError('NOT_FOUND', 'You are not a driver');
      const { rows: totals } = await db.execute<{
        today_net: string;
        today_rides: number;
        week_net: string;
        unsettled_cash: string;
      }>(sql`
        SELECT
          COALESCE(SUM(net_earning_paise) FILTER (WHERE (created_at AT TIME ZONE 'Asia/Kolkata')::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date), 0) AS today_net,
          COUNT(*) FILTER (WHERE (created_at AT TIME ZONE 'Asia/Kolkata')::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date)::int AS today_rides,
          COALESCE(SUM(net_earning_paise) FILTER (WHERE created_at > NOW() - INTERVAL '7 days'), 0) AS week_net,
          COALESCE(SUM(cash_collected_paise) FILTER (WHERE status = 'UNSETTLED'), 0) AS unsettled_cash
        FROM driver_earnings WHERE driver_id = ${driver.id}`);
      const { rows: recent } = await db.execute<{
        ride_id: string;
        gross_fare_paise: string;
        commission_paise: string;
        net_earning_paise: string;
        cash_collected_paise: string;
        created_at: Date;
      }>(sql`
        SELECT ride_id, gross_fare_paise, commission_paise, net_earning_paise, cash_collected_paise, created_at
        FROM driver_earnings WHERE driver_id = ${driver.id} ORDER BY created_at DESC LIMIT 20`);
      const t = totals[0];
      return {
        todayNetPaise: Number(t?.today_net ?? 0),
        todayRides: t?.today_rides ?? 0,
        last7DaysNetPaise: Number(t?.week_net ?? 0),
        unsettledCashPaise: Number(t?.unsettled_cash ?? 0),
        recent: recent.map((r) => ({
          rideId: r.ride_id,
          grossFarePaise: Number(r.gross_fare_paise),
          commissionPaise: Number(r.commission_paise),
          netEarningPaise: Number(r.net_earning_paise),
          cashCollectedPaise: Number(r.cash_collected_paise),
          createdAt: new Date(r.created_at).toISOString(),
        })),
      };
    },
  };
}

export type PaymentsService = ReturnType<typeof createPaymentsService>;
