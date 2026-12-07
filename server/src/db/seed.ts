/**
 * Local demo data: one verified user with wallets, beneficiaries, the brief's
 * example rules and three months of salary history.
 *
 * Runs only against the offline simulators (no PAYSTACK_SECRET_KEY / DOJAH_APP_ID),
 * because it completes KYC with the simulator's test BVN. On a real sandbox,
 * sign up through the app instead. Stop the dev server first when using the
 * embedded database (PGlite allows one process at a time).
 *
 *   npm run seed
 *
 * Demo sign-in (test values for local use only):
 *   email:    demo@paysplit.test
 *   password: Demo-Pass-2026
 */
import { buildApp } from '../app.js';
import type { Ctx } from '../context.js';
import { config } from '../lib/config.js';
import { logger } from '../lib/logger.js';
import { OutboxEmailProvider } from '../providers/email/email.js';
import { SimulatedKycProvider } from '../providers/kyc/simulator.js';
import { SimulatedPaymentProvider } from '../providers/payments/simulator.js';
import { ensureAdmin } from '../services/auth.js';
import { handlePaymentEvent } from '../services/webhooks.js';
import { drainOnce } from '../worker/worker.js';
import { createDb } from './db.js';

const DEMO_EMAIL = process.env.SEED_EMAIL ?? 'demo@paysplit.test';
const DEMO_PASSWORD = process.env.SEED_PASSWORD ?? 'Demo-Pass-2026';
const DAY = 86_400_000;

if (config.PAYSTACK_SECRET_KEY || config.DOJAH_APP_ID) {
  console.error('Seeding uses the offline simulators. Unset PAYSTACK_SECRET_KEY and DOJAH_APP_ID, or sign up through the app on a real sandbox.');
  process.exit(1);
}

const db = await createDb({ url: config.DATABASE_URL, pgliteDir: config.PGLITE_DIR });
const existing = await db.query('SELECT 1 FROM users WHERE email = $1', [DEMO_EMAIL]);
if (existing.rows[0]) {
  console.log(`${DEMO_EMAIL} already exists; nothing to do.`);
  await db.close();
  process.exit(0);
}

const payments = new SimulatedPaymentProvider();
payments.webhookDelayMs = 0;
const email = new OutboxEmailProvider();
const kyc = new SimulatedKycProvider();
const ctx: Ctx = { db, payments, email, kycFor: (c) => (c === 'NG' ? kyc : null), now: () => new Date() };
// Only the simulated payment date is backdated: it decides each salary's pay cycle, so the
// dashboard gets two months of history. The app clock stays real so queued jobs fall due.
let offset = -62 * DAY;
payments.now = () => new Date(Date.now() + offset);
payments.deliver = async (event) => void (await handlePaymentEvent(ctx, event, { event: event.kind }));
await ensureAdmin(ctx);

// Drive the real HTTP API in-process so the seed exercises the same validation as the app.
const app = buildApp(ctx);
const server = app.listen(0);
const port = (server.address() as { port: number }).port;
const origin = config.APP_URL;
let cookie = '';
async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(`http://127.0.0.1:${port}/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie, 'Idempotency-Key': crypto.randomUUID() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = res.headers.get('set-cookie');
  if (set?.startsWith('ps_sid=')) cookie = set.split(';')[0];
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(json)}`);
  return json;
}
async function settle() {
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 10));
    if ((await drainOnce(ctx, 50)) === 0 && (await drainOnce(ctx, 50)) === 0) return;
  }
}

try {
  await call('POST', '/auth/register', { firstName: 'Paul', lastName: 'Adeyemi', email: DEMO_EMAIL, password: DEMO_PASSWORD, confirmPassword: DEMO_PASSWORD });
  await settle();
  const token = email.messages.find((m) => m.to.email === DEMO_EMAIL)!.text.match(/token=([\w-]+)/)![1];
  await call('POST', '/auth/verify-email', { token });
  await call('POST', '/auth/login', { email: DEMO_EMAIL, password: DEMO_PASSWORD });
  await call('PATCH', '/me', { country: 'NG', phone: '+2348031234567', expectedSalaryDay: 25, expectedSalaryAmount: 600_000_00 });
  await call('POST', '/kyc/identity', { idType: 'bvn', idNumber: '22222222222' });
  await call('POST', '/kyc/liveness', { image: 'A'.repeat(6000) });
  await settle();

  const savings = await call('POST', '/wallets', { name: 'House savings', category: 'savings', targetAmount: 2_000_000_00 });
  const emergency = await call('POST', '/wallets', { name: 'Emergency fund', category: 'emergency', targetAmount: 500_000_00 });
  const mum = await call('POST', '/beneficiaries', { name: 'Mum', category: 'family', bankCode: '058', accountNumber: '0123456789' });
  const bro = await call('POST', '/beneficiaries', { name: 'Tunde (brother)', category: 'family', bankCode: '044', accountNumber: '0234567891' });
  const church = await call('POST', '/beneficiaries', { name: 'Church tithe', category: 'other', bankCode: '057', accountNumber: '0345678912' });

  const rule = (name: string, destinationType: string, destinationId: string, priority: number, a: { fixedAmount?: number; percentBp?: number }) =>
    call('POST', '/rules', { name, destinationType, destinationId, priority, activate: true, method: a.percentBp ? 'percentage' : 'fixed', ...a });
  // The brief's example: 600,000 -> 10%, 100,000 to Mum, 50,000 to brother, 200,000 saved.
  await rule('Tithe', 'beneficiary', church.id, 1, { percentBp: 1000 });
  await rule('Send to Mum', 'beneficiary', mum.id, 2, { fixedAmount: 100_000_00 });
  await rule('Support Tunde', 'beneficiary', bro.id, 3, { fixedAmount: 50_000_00 });
  await rule('House savings', 'wallet', savings.id, 4, { fixedAmount: 200_000_00 });
  await rule('Emergency fund', 'wallet', emergency.id, 5, { percentBp: 500 });

  // Three paydays, one per month.
  for (const [amount, shift] of [[600_000_00, 0], [600_000_00, 31 * DAY], [650_000_00, 31 * DAY]] as const) {
    offset += shift;
    await call('POST', '/dev/simulate-salary', { amount });
    await settle();
  }
  logger.info({ email: DEMO_EMAIL }, 'demo data seeded');
  console.log(`\nSeeded. Sign in at ${config.APP_URL}/login as ${DEMO_EMAIL} (password in server/src/db/seed.ts).`);
} finally {
  server.close();
  await db.close();
}
