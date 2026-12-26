import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Redis } from 'ioredis';
import { ProviderCaller, RetryableProviderError } from '../../shared/provider-call.ts';

// Payment gateway behind an interface (AI rule R-15). The fake is for development and tests only
// (env refuses it in production). Razorpay is the real one (Q10), driven through its REST API.

export interface WebhookEvent {
  eventId: string;
  type: 'PAID' | 'FAILED' | 'IGNORED';
  gatewayOrderId: string | null;
  gatewayPaymentId: string | null;
  amountPaise: number | null;
  raw: unknown;
}

export interface PaymentGateway {
  readonly name: 'fake' | 'razorpay';
  readonly publicKeyId: string | null;
  createOrder(input: { amountPaise: number; receipt: string }): Promise<{ orderId: string }>;
  /** The app's checkout result. A valid signature proves the gateway confirmed this payment for this order. */
  verifyCheckout(input: { orderId: string; paymentId: string; signature: string }): boolean;
  /** Verifies the webhook signature over the RAW body (AI rule R-46), then parses it. Null = invalid. */
  parseWebhook(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): WebhookEvent | null;
  fetchOrderStatus(orderId: string): Promise<'PAID' | 'FAILED' | 'PENDING'>;
}

const hmacHex = (secret: string, data: string | Buffer) =>
  createHmac('sha256', secret).update(data).digest('hex');

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const header = (headers: Record<string, string | string[] | undefined>, name: string) => {
  const value = headers[name];
  return typeof value === 'string' ? value : undefined;
};

/**
 * Development and tests only. Orders "exist" in Redis; `simulate()` plays the gateway's part, producing the same
 * signed webhook a real gateway would send, so the real webhook code path runs.
 */
export class FakeGateway implements PaymentGateway {
  readonly name = 'fake' as const;
  readonly publicKeyId = null;

  constructor(
    private readonly secret: string,
    private readonly redis: Redis,
  ) {}

  async createOrder({ amountPaise }: { amountPaise: number; receipt: string }) {
    const orderId = `order_fake_${randomUUID().replace(/-/g, '')}`;
    await this.redis.set(
      `fakepay:${orderId}`,
      JSON.stringify({ amountPaise, status: 'PENDING' }),
      'EX',
      86_400,
    );
    return { orderId };
  }

  signCheckout(orderId: string, paymentId: string) {
    return hmacHex(this.secret, `${orderId}|${paymentId}`);
  }

  verifyCheckout({
    orderId,
    paymentId,
    signature,
  }: {
    orderId: string;
    paymentId: string;
    signature: string;
  }) {
    return sameText(this.signCheckout(orderId, paymentId), signature);
  }

  signWebhook(rawBody: string) {
    return hmacHex(this.secret, rawBody);
  }

  parseWebhook(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): WebhookEvent | null {
    const signature = header(headers, 'x-fake-signature');
    if (!signature || !sameText(this.signWebhook(rawBody.toString('utf8')), signature)) return null;
    const body = JSON.parse(rawBody.toString('utf8')) as {
      id: string;
      type: 'PAID' | 'FAILED';
      orderId: string;
      paymentId: string;
      amountPaise: number;
    };
    return {
      eventId: body.id,
      type: body.type,
      gatewayOrderId: body.orderId,
      gatewayPaymentId: body.paymentId,
      amountPaise: body.amountPaise,
      raw: body,
    };
  }

  async fetchOrderStatus(orderId: string) {
    const raw = await this.redis.get(`fakepay:${orderId}`);
    return raw ? (JSON.parse(raw) as { status: 'PAID' | 'FAILED' | 'PENDING' }).status : 'FAILED';
  }

  /** Plays the gateway: marks the order and returns the signed webhook to deliver. */
  async simulate(orderId: string, outcome: 'PAID' | 'FAILED') {
    const raw = await this.redis.get(`fakepay:${orderId}`);
    if (!raw) throw new Error('unknown fake order');
    const order = JSON.parse(raw) as { amountPaise: number };
    await this.redis.set(
      `fakepay:${orderId}`,
      JSON.stringify({ ...order, status: outcome }),
      'EX',
      86_400,
    );
    const body = JSON.stringify({
      id: `evt_fake_${randomUUID()}`,
      type: outcome,
      orderId,
      paymentId: `pay_fake_${randomUUID().replace(/-/g, '')}`,
      amountPaise: order.amountPaise,
    });
    return { body, signature: this.signWebhook(body) };
  }
}

/**
 * Razorpay over REST (orders, checkout signature, webhooks). Needs the owner's keys in .env; not yet exercised
 * against the live API (Q75). Amounts are paise, as Razorpay expects.
 */
export class RazorpayGateway implements PaymentGateway {
  readonly name = 'razorpay' as const;
  private readonly caller = new ProviderCaller('Razorpay');
  private readonly auth: string;

  constructor(
    readonly publicKeyId: string,
    private readonly keySecret: string,
    private readonly webhookSecret: string,
    private readonly baseUrl = 'https://api.razorpay.com/v1',
  ) {
    this.auth = `Basic ${Buffer.from(`${publicKeyId}:${keySecret}`).toString('base64')}`;
  }

  private async request<T>(
    path: string,
    init: { method: 'GET' | 'POST'; body?: unknown },
  ): Promise<T> {
    return this.caller.call(async (signal) => {
      let res: Response;
      try {
        res = await fetch(`${this.baseUrl}${path}`, {
          method: init.method,
          headers: { Authorization: this.auth, 'Content-Type': 'application/json' },
          body: init.body === undefined ? undefined : JSON.stringify(init.body),
          signal,
        });
      } catch (e) {
        throw new RetryableProviderError(String(e));
      }
      if (res.status >= 500 || res.status === 429)
        throw new RetryableProviderError(`Razorpay ${res.status}`);
      if (!res.ok) throw new Error(`Razorpay refused the request (${res.status})`);
      return (await res.json()) as T;
    });
  }

  async createOrder({ amountPaise, receipt }: { amountPaise: number; receipt: string }) {
    const order = await this.request<{ id: string }>('/orders', {
      method: 'POST',
      body: { amount: amountPaise, currency: 'INR', receipt },
    });
    return { orderId: order.id };
  }

  verifyCheckout({
    orderId,
    paymentId,
    signature,
  }: {
    orderId: string;
    paymentId: string;
    signature: string;
  }) {
    return sameText(hmacHex(this.keySecret, `${orderId}|${paymentId}`), signature);
  }

  parseWebhook(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): WebhookEvent | null {
    const signature = header(headers, 'x-razorpay-signature');
    if (!signature || !sameText(hmacHex(this.webhookSecret, rawBody), signature)) return null;
    const body = JSON.parse(rawBody.toString('utf8')) as {
      event?: string;
      payload?: { payment?: { entity?: { id?: string; order_id?: string; amount?: number } } };
    };
    const entity = body.payload?.payment?.entity;
    const type =
      body.event === 'payment.captured' || body.event === 'order.paid'
        ? 'PAID'
        : body.event === 'payment.failed'
          ? 'FAILED'
          : 'IGNORED';
    const eventId =
      header(headers, 'x-razorpay-event-id') ?? `${body.event}:${entity?.id ?? 'unknown'}`;
    return {
      eventId,
      type,
      gatewayOrderId: entity?.order_id ?? null,
      gatewayPaymentId: entity?.id ?? null,
      amountPaise: entity?.amount ?? null,
      raw: body,
    };
  }

  async fetchOrderStatus(orderId: string) {
    const order = await this.request<{ status: string }>(`/orders/${encodeURIComponent(orderId)}`, {
      method: 'GET',
    });
    return order.status === 'paid' ? 'PAID' : 'PENDING';
  }
}

/** Picks the gateway from config. Env validation guarantees the keys exist for razorpay and refuses fake in production. */
export function createGateway(
  env: {
    PAYMENT_PROVIDER: 'fake' | 'razorpay';
    JWT_SECRET: string;
    RAZORPAY_KEY_ID?: string | undefined;
    RAZORPAY_KEY_SECRET?: string | undefined;
    RAZORPAY_WEBHOOK_SECRET?: string | undefined;
  },
  redis: Redis,
): PaymentGateway {
  if (env.PAYMENT_PROVIDER === 'razorpay') {
    return new RazorpayGateway(
      env.RAZORPAY_KEY_ID as string,
      env.RAZORPAY_KEY_SECRET as string,
      env.RAZORPAY_WEBHOOK_SECRET as string,
    );
  }
  return new FakeGateway(
    createHmac('sha256', env.JWT_SECRET).update('fake-gateway').digest('hex'),
    redis,
  );
}
