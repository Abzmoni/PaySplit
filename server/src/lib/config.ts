import { z } from 'zod';

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(4000),
  /** Public URL of the web app (used in emails and provider callbacks). */
  APP_URL: z.string().url().default('http://localhost:5173'),
  DATABASE_URL: z.string().optional(),
  PGLITE_DIR: z.string().default('./.data/pglite'),
  /** 32 bytes, base64. Encrypts BVN/NIN and beneficiary account numbers at rest. */
  DATA_ENCRYPTION_KEY: z.string().optional(),
  SESSION_TTL_HOURS: z.coerce.number().default(12),
  ADMIN_EMAIL: z.string().email().optional(),
  ADMIN_PASSWORD: z.string().min(12).optional(),
  WORKER_ENABLED: bool.default('true'),
  WORKER_POLL_MS: z.coerce.number().default(2000),
  /** Shared secret for an external cron ping (keeps free hosts awake). */
  CRON_SECRET: z.string().optional(),
  // Providers. With no keys the in-process simulators are used (offline demo, local dev, tests).
  PAYSTACK_SECRET_KEY: z.string().optional(),
  PAYSTACK_DVA_BANK: z.string().default('test-bank'),
  DOJAH_APP_ID: z.string().optional(),
  DOJAH_SECRET_KEY: z.string().optional(),
  DOJAH_BASE_URL: z.string().url().default('https://sandbox.dojah.io'),
  /** Sandbox identities return fixed test names, so name matching is advisory by default. */
  KYC_REQUIRE_NAME_MATCH: bool.default('false'),
  KYC_MIN_SELFIE_CONFIDENCE: z.coerce.number().default(60),
  BREVO_API_KEY: z.string().optional(),
  EMAIL_FROM_ADDRESS: z.string().email().default('no-reply@paysplit.local'),
  EMAIL_FROM_NAME: z.string().default('PaySplit'),
  // Tier limits for verified users' external transfers, in kobo. Unverified users can't move money at all.
  TIER2_MAX_TRANSFER: z.coerce.number().int().positive().default(100_000_000), // ₦1,000,000
  TIER2_DAILY_TRANSFER_LIMIT: z.coerce.number().int().positive().default(500_000_000), // ₦5,000,000
  // Error tracking (Sentry free tier). Optional.
  SENTRY_DSN: z.string().url().optional(),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration', parsed.error.flatten().fieldErrors);
  process.exit(1);
}
export const config = parsed.data;
export const isProd = config.NODE_ENV === 'production';
export const isTest = config.NODE_ENV === 'test';

if (isProd) {
  const missing = (['DATABASE_URL', 'DATA_ENCRYPTION_KEY'] as const).filter((k) => !config[k]);
  if (missing.length) {
    console.error(`Missing required production settings: ${missing.join(', ')}`);
    process.exit(1);
  }
}
