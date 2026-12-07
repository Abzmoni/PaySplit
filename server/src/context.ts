import type { Db } from './db/db.js';
import { config } from './lib/config.js';
import { logger } from './lib/logger.js';
import type { PaymentProvider } from './providers/payments/port.js';
import { PaystackProvider } from './providers/payments/paystack.js';
import { SimulatedPaymentProvider } from './providers/payments/simulator.js';
import type { KycProvider } from './providers/kyc/port.js';
import { DojahProvider } from './providers/kyc/dojah.js';
import { SimulatedKycProvider } from './providers/kyc/simulator.js';
import type { EmailProvider } from './providers/email/email.js';
import { BrevoEmailProvider, OutboxEmailProvider } from './providers/email/email.js';

/** Everything a service needs, injected so tests can swap providers and the clock. */
export interface Ctx {
  db: Db;
  payments: PaymentProvider;
  /** Region router: picks the verification adapter for a country (ISO-2). */
  kycFor(country: string): KycProvider | null;
  email: EmailProvider;
  now(): Date;
}

export function buildProviders(): Omit<Ctx, 'db' | 'now'> {
  const payments: PaymentProvider = config.PAYSTACK_SECRET_KEY
    ? new PaystackProvider(config.PAYSTACK_SECRET_KEY, config.PAYSTACK_DVA_BANK)
    : new SimulatedPaymentProvider();

  const nigeria: KycProvider =
    config.DOJAH_APP_ID && config.DOJAH_SECRET_KEY
      ? new DojahProvider(config.DOJAH_APP_ID, config.DOJAH_SECRET_KEY, config.DOJAH_BASE_URL)
      : new SimulatedKycProvider();

  // Region router. Only the Nigerian path is implemented (BVN/NIN + liveness);
  // other countries get a clear "not yet supported" status rather than a fake pass.
  const kycFor = (country: string) => (country === 'NG' ? nigeria : null);

  const email: EmailProvider = config.BREVO_API_KEY ? new BrevoEmailProvider(config.BREVO_API_KEY) : new OutboxEmailProvider();

  logger.info({ payments: payments.name, kyc: nigeria.name, email: email.name }, 'providers configured');
  return { payments, kycFor, email };
}

export const SUPPORTED_COUNTRIES = [
  { code: 'NG', name: 'Nigeria', dialCode: '+234', kyc: true },
  { code: 'GH', name: 'Ghana', dialCode: '+233', kyc: false },
  { code: 'KE', name: 'Kenya', dialCode: '+254', kyc: false },
  { code: 'GB', name: 'United Kingdom', dialCode: '+44', kyc: false },
  { code: 'US', name: 'United States', dialCode: '+1', kyc: false },
];
