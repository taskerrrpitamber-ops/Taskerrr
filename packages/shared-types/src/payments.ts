import type { PaymentMethod } from './rides.ts';
import type { PaymentStatus } from './statuses.ts';

// Phase 6 slice A: payment and earnings contracts. Money in paise (AI rule R-20).

/** What the app needs to open the gateway's checkout (Razorpay: order id + public key id). */
export interface CheckoutOrder {
  paymentId: string;
  gateway: 'fake' | 'razorpay';
  gatewayOrderId: string;
  amountPaise: number;
  currency: 'INR';
  /** Public key for the checkout SDK; null for the fake gateway. */
  keyId: string | null;
}

export interface RidePayment {
  rideId: string;
  amountPaise: number;
  method: PaymentMethod;
  status: PaymentStatus | 'UNPAID';
  paidAt: string | null;
}

export interface EarningsLine {
  rideId: string;
  grossFarePaise: number;
  commissionPaise: number;
  netEarningPaise: number;
  cashCollectedPaise: number;
  createdAt: string;
}

export interface DriverEarnings {
  /** Asia/Kolkata calendar day. */
  todayNetPaise: number;
  todayRides: number;
  last7DaysNetPaise: number;
  /** Cash kept from customers that isn't settled yet (owed against net earnings). */
  unsettledCashPaise: number;
  recent: EarningsLine[];
}

export interface WalletTransaction {
  id: string;
  type: 'CREDIT' | 'DEBIT';
  reason: 'TOPUP' | 'RIDE_PAYMENT' | 'REFUND' | 'ADJUSTMENT';
  amountPaise: number;
  balanceAfterPaise: number;
  description: string | null;
  rideId: string | null;
  createdAt: string;
}

export interface Wallet {
  balancePaise: number;
  transactions: WalletTransaction[];
}

export interface PayoutPreview {
  driverId: string;
  ridesCount: number;
  netEarningsPaise: number;
  cashKeptPaise: number;
  /** net earnings − cash kept; negative means the driver owes Taskerrr. */
  amountPaise: number;
}

export interface Payout {
  id: string;
  amountPaise: number;
  ridesCount: number;
  reference: string;
  createdAt: string;
}
