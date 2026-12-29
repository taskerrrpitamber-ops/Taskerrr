import { z } from 'zod';

const baseSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']),
  PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  /** `console` prints login OTPs to stdout and is refused outside development (AI rule R-49). */
  SMS_PROVIDER: z.enum(['console', 'memory']).default('console'),
  /** `console` prints push titles instead of sending them (dev); `memory` is for tests. Real push waits on Q80. */
  PUSH_PROVIDER: z.enum(['console', 'memory']).default('console'),
  /** `local` keeps files on this machine; dev and test only. Real S3 arrives with owner approval. */
  STORAGE_PROVIDER: z.enum(['local']).default('local'),
  LOCAL_STORAGE_DIR: z.string().default('.uploads'),
  /** Base URL the apps use to reach this API (signed upload links point here in local storage mode). */
  PUBLIC_API_URL: z.string().url().optional(),
  /** Customer website base URL, used in share-trip links. */
  PUBLIC_WEB_URL: z.string().url().default('http://localhost:3000'),
  /** `fake` estimates routes from straight-line distance; never allowed in production (fares would be wrong). */
  MAPS_PROVIDER: z.enum(['fake']).default('fake'),
  /** `fake` is for development and tests only. `razorpay` needs the three keys below (owner puts them in .env). */
  PAYMENT_PROVIDER: z.enum(['fake', 'razorpay']).default('fake'),
  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
  CORS_ORIGINS: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean),
    ),
});

const envSchema = baseSchema.superRefine((env, ctx) => {
  // Fail closed: fake SMS providers only where no real person can be texted.
  if (env.SMS_PROVIDER === 'console' && env.NODE_ENV !== 'development') {
    ctx.addIssue({
      code: 'custom',
      path: ['SMS_PROVIDER'],
      message: 'console SMS is only allowed in development',
    });
  }
  if (env.PAYMENT_PROVIDER === 'fake' && env.NODE_ENV === 'production') {
    ctx.addIssue({
      code: 'custom',
      path: ['PAYMENT_PROVIDER'],
      message: 'fake payments are not allowed in production',
    });
  }
  if (
    env.PAYMENT_PROVIDER === 'razorpay' &&
    !(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET && env.RAZORPAY_WEBHOOK_SECRET)
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['PAYMENT_PROVIDER'],
      message: 'razorpay needs RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET and RAZORPAY_WEBHOOK_SECRET',
    });
  }
  if (env.MAPS_PROVIDER === 'fake' && env.NODE_ENV === 'production') {
    ctx.addIssue({
      code: 'custom',
      path: ['MAPS_PROVIDER'],
      message: 'fake maps are not allowed in production',
    });
  }
  if (env.STORAGE_PROVIDER === 'local' && env.NODE_ENV === 'production') {
    ctx.addIssue({
      code: 'custom',
      path: ['STORAGE_PROVIDER'],
      message: 'local storage is not allowed in production',
    });
  }
  if (env.PUSH_PROVIDER === 'console' && env.NODE_ENV === 'production') {
    ctx.addIssue({
      code: 'custom',
      path: ['PUSH_PROVIDER'],
      message: 'console push sends nothing and is not allowed in production',
    });
  }
  if (env.PUSH_PROVIDER === 'memory' && env.NODE_ENV !== 'test') {
    ctx.addIssue({
      code: 'custom',
      path: ['PUSH_PROVIDER'],
      message: 'memory push is only allowed in tests',
    });
  }
  if (env.SMS_PROVIDER === 'memory' && env.NODE_ENV !== 'test') {
    ctx.addIssue({
      code: 'custom',
      path: ['SMS_PROVIDER'],
      message: 'memory SMS is only allowed in tests',
    });
  }
});

export type Env = z.infer<typeof envSchema>;

/** Fails fast at startup when configuration is missing or invalid (AI rule R-17). */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${problems}`);
  }
  return parsed.data;
}

/** Loads backend/.env when present. The file is owner-managed and never committed. */
export function loadDotEnvIfPresent(): void {
  try {
    process.loadEnvFile('.env');
  } catch {
    // No .env file: rely on the real environment.
  }
}
