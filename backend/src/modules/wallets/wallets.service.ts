import type { Pool } from 'pg';
import type { CheckoutOrder, Wallet } from '@taskerrr/shared-types';
import { LIMITS } from '../../config/limits.ts';
import { dbOf } from '../../db/client.ts';
import { AppError } from '../../shared/errors.ts';
import { withTransaction } from '../../shared/transaction.ts';
import { recordAudit } from '../audit/audit.repository.ts';
import type { PaymentsService } from '../payments/payments.service.ts';
import { creditWallet, debitWallet, walletOf } from './wallets.repository.ts';

export function createWalletsService(deps: { pool: Pool; payments: PaymentsService }) {
  const { pool, payments } = deps;
  const db = dbOf(pool);
  const W = LIMITS.wallet;

  return {
    wallet: (userId: string): Promise<Wallet> => walletOf(db, userId),

    /** Top-up through the gateway; the wallet is credited only when the payment succeeds (webhook/verify/reconcile). */
    async topup(userId: string, amountPaise: number, clientKey: string): Promise<CheckoutOrder> {
      if (amountPaise < W.minTopupPaise || amountPaise > W.maxTopupPaise) {
        throw new AppError(
          'VALIDATION_FAILED',
          `Top up between ₹${W.minTopupPaise / 100} and ₹${W.maxTopupPaise / 100}`,
        );
      }
      const { balancePaise } = await walletOf(db, userId);
      if (balancePaise + amountPaise > W.maxBalancePaise) {
        throw new AppError(
          'LIMIT_REACHED',
          `Your wallet can hold up to ₹${W.maxBalancePaise / 100}`,
        );
      }
      return payments.createTopup(userId, amountPaise, clientKey);
    },

    /** Admin correction: a new ledger entry, never an edit (AI rule R-26). Audited, idempotent by key. */
    async adjust(
      adminId: string,
      userId: string,
      amountPaise: number,
      reason: string,
      key: string,
      requestId?: string,
    ): Promise<Wallet> {
      await withTransaction(pool, async (client) => {
        const tx = dbOf(client);
        const entry = {
          userId,
          amountPaise: Math.abs(amountPaise),
          reason: 'ADJUSTMENT' as const,
          idempotencyKey: `adjust:${key}`,
          description: reason,
          createdBy: adminId,
        };
        const applied =
          amountPaise > 0 ? await creditWallet(tx, entry) : await debitWallet(tx, entry);
        if (applied) {
          await recordAudit(tx, {
            actorId: adminId,
            action: 'WALLET_ADJUSTED',
            entityType: 'user',
            entityId: userId,
            after: { amountPaise },
            reason,
            requestId: requestId ?? null,
          });
        }
      });
      return walletOf(db, userId);
    },
  };
}

export type WalletsService = ReturnType<typeof createWalletsService>;
