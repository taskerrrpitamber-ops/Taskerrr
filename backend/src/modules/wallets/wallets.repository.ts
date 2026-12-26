import { sql } from 'drizzle-orm';
import type { Wallet, WalletTransaction } from '@taskerrr/shared-types';
import { LIMITS } from '../../config/limits.ts';
import type { Db } from '../../db/client.ts';
import { AppError } from '../../shared/errors.ts';

export interface LedgerEntry {
  userId: string;
  amountPaise: number;
  reason: WalletTransaction['reason'];
  /** Unique per business event: a repeat (retry, duplicate webhook) changes nothing (loop rules B5). */
  idempotencyKey: string;
  rideId?: string | null;
  paymentId?: string | null;
  description?: string | null;
  createdBy?: string | null;
}

/**
 * Locks (creating if needed) the user's wallet row. Lock order B1: `wallets` comes after payments; callers must
 * not lock rides/drivers/payments after calling this.
 */
async function lockWallet(tx: Db, userId: string): Promise<{ id: string; balance: number }> {
  await tx.execute(
    sql`INSERT INTO wallets (user_id) VALUES (${userId}) ON CONFLICT (user_id) DO NOTHING`,
  );
  const { rows } = await tx.execute<{ id: string; balance_paise: string }>(sql`
    SELECT id, balance_paise FROM wallets WHERE user_id = ${userId} FOR UPDATE`);
  const row = rows[0] as { id: string; balance_paise: string };
  return { id: row.id, balance: Number(row.balance_paise) };
}

/** Returns false when this idempotency key was already applied (checked AFTER taking the wallet lock). */
async function apply(tx: Db, entry: LedgerEntry, type: 'CREDIT' | 'DEBIT'): Promise<boolean> {
  const wallet = await lockWallet(tx, entry.userId);
  const { rows: seen } = await tx.execute(
    sql`SELECT 1 FROM wallet_transactions WHERE idempotency_key = ${entry.idempotencyKey}`,
  );
  if (seen.length > 0) return false;
  const after =
    type === 'CREDIT' ? wallet.balance + entry.amountPaise : wallet.balance - entry.amountPaise;
  if (after < 0)
    throw new AppError('INSUFFICIENT_BALANCE', 'Not enough money in your Taskerrr wallet', {
      balancePaise: wallet.balance,
    });
  // Balance and ledger in one transaction (PDF p.4); the CHECK constraint is the last line of defence.
  await tx.execute(
    sql`UPDATE wallets SET balance_paise = ${after}, updated_at = NOW() WHERE id = ${wallet.id}`,
  );
  await tx.execute(sql`
    INSERT INTO wallet_transactions (wallet_id, ride_id, payment_id, transaction_type, reason, amount_paise, balance_after_paise,
                                     description, idempotency_key, created_by)
    VALUES (${wallet.id}, ${entry.rideId ?? null}, ${entry.paymentId ?? null}, ${type}, ${entry.reason}, ${entry.amountPaise}, ${after},
            ${entry.description ?? null}, ${entry.idempotencyKey}, ${entry.createdBy ?? null})`);
  return true;
}

export const creditWallet = (tx: Db, entry: LedgerEntry) => apply(tx, entry, 'CREDIT');
export const debitWallet = (tx: Db, entry: LedgerEntry) => apply(tx, entry, 'DEBIT');

export async function walletOf(db: Db, userId: string): Promise<Wallet> {
  const { rows: w } = await db.execute<{ id: string; balance_paise: string }>(
    sql`SELECT id, balance_paise FROM wallets WHERE user_id = ${userId}`,
  );
  const wallet = w[0];
  if (!wallet) return { balancePaise: 0, transactions: [] };
  const { rows } = await db.execute<{
    id: string;
    transaction_type: 'CREDIT' | 'DEBIT';
    reason: WalletTransaction['reason'];
    amount_paise: string;
    balance_after_paise: string;
    description: string | null;
    ride_id: string | null;
    created_at: Date;
  }>(sql`
    SELECT id, transaction_type, reason, amount_paise, balance_after_paise, description, ride_id, created_at
    FROM wallet_transactions WHERE wallet_id = ${wallet.id} ORDER BY created_at DESC LIMIT ${LIMITS.wallet.recentTransactions}`);
  return {
    balancePaise: Number(wallet.balance_paise),
    transactions: rows.map((r) => ({
      id: r.id,
      type: r.transaction_type,
      reason: r.reason,
      amountPaise: Number(r.amount_paise),
      balanceAfterPaise: Number(r.balance_after_paise),
      description: r.description,
      rideId: r.ride_id,
      createdAt: new Date(r.created_at).toISOString(),
    })),
  };
}
