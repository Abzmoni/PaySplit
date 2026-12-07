import { Router } from 'express';
import { z } from 'zod';
import type { Ctx } from '../../context.js';
import { SUPPORTED_COUNTRIES } from '../../context.js';
import { config, isProd } from '../../lib/config.js';
import { AppError, notFound } from '../../lib/errors.js';
import * as auth from '../../services/auth.js';
import { audit } from '../../services/audit.js';
import * as dest from '../../services/destinations.js';
import { dashboard } from '../../services/dashboard.js';
import { kycStatus, submitIdentity, submitLiveness } from '../../services/kyc.js';
import * as rules from '../../services/rules.js';
import { getSalaryAccount } from '../../services/salaryAccount.js';
import { enqueue } from '../../services/jobs.js';
import * as splits from '../../services/splits.js';
import * as txs from '../../services/transactions.js';
import { OutboxEmailProvider } from '../../providers/email/email.js';
import { SimulatedPaymentProvider } from '../../providers/payments/simulator.js';
import {
  USER_COOKIE,
  actorOf,
  authLimiter,
  cookieOptions,
  emailLimiter,
  h,
  idempotent,
  kycLimiter,
  requireSession,
  requireVerifiedEmail,
  sensitiveLimiter,
} from '../middleware.js';
import { reference } from '../../lib/crypto.js';

// ------------------------------------------------------------------ schemas
const name = z.string().trim().min(1, 'Required').max(60);
const email = z.string().trim().toLowerCase().email('Enter a valid email address').max(254);
const password = z.string().min(1, 'Required').max(128);
const uuid = z.string().uuid();
/** Money in the API is always integer minor units (kobo). */
const kobo = z.number().int('Amount must be in kobo (integer)').positive().max(1_000_000_000_00);
const page = z.coerce.number().int().min(1).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(20);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

const phoneRules: Record<string, RegExp> = {
  NG: /^\+234[789][01]\d{8}$/,
  GH: /^\+233\d{9}$/,
  KE: /^\+254[17]\d{8}$/,
  GB: /^\+447\d{9}$/,
  US: /^\+1\d{10}$/,
};

export function userRoutes(ctx: Ctx): Router {
  const r = Router();
  const authed = [requireSession(ctx, 'user')];
  const verified = [requireSession(ctx, 'user'), requireVerifiedEmail];

  // ------------------------------------------------------------- auth
  r.post('/auth/register', authLimiter, h(async (req, res) => {
    const body = z
      .object({ firstName: name, lastName: name, email, password, confirmPassword: z.string() })
      .refine((b) => b.password === b.confirmPassword, { message: 'Passwords do not match', path: ['confirmPassword'] })
      .parse(req.body);
    await auth.register(ctx, body, req.ip);
    // Same response whether or not the email already existed.
    res.status(202).json({ message: 'Check your inbox for a verification link.' });
  }));

  r.post('/auth/verify-email', authLimiter, h(async (req, res) => {
    const { token } = z.object({ token: z.string().min(10).max(200) }).parse(req.body);
    await auth.verifyEmail(ctx, token);
    res.json({ ok: true });
  }));

  r.post('/auth/resend-verification', emailLimiter, h(async (req, res) => {
    const body = z.object({ email }).parse(req.body);
    await auth.resendVerification(ctx, body.email);
    res.status(202).json({ message: 'If that account needs verifying, we sent a new link.' });
  }));

  r.post('/auth/login', authLimiter, h(async (req, res) => {
    const body = z.object({ email, password }).parse(req.body);
    const { token } = await auth.login(ctx, { ...body, role: 'user', ip: req.ip, userAgent: req.get('user-agent') });
    res.cookie(USER_COOKIE, token, cookieOptions('/'));
    const me = await auth.sessionUser(ctx, token);
    res.json({ user: me });
  }));

  r.post('/auth/logout', ...authed, h(async (req, res) => {
    await auth.logout(ctx, req.user!.sessionId);
    res.clearCookie(USER_COOKIE, { path: '/' });
    res.json({ ok: true });
  }));

  r.post('/auth/forgot-password', emailLimiter, h(async (req, res) => {
    const body = z.object({ email }).parse(req.body);
    await auth.forgotPassword(ctx, body.email, 'user');
    res.status(202).json({ message: 'If an account exists for that email, a reset link is on its way.' });
  }));

  r.post('/auth/reset-password', authLimiter, h(async (req, res) => {
    const body = z
      .object({ token: z.string().min(10).max(200), password, confirmPassword: z.string() })
      .refine((b) => b.password === b.confirmPassword, { message: 'Passwords do not match', path: ['confirmPassword'] })
      .parse(req.body);
    await auth.resetPassword(ctx, body.token, body.password);
    res.json({ ok: true });
  }));

  r.post('/auth/change-password', ...authed, sensitiveLimiter, h(async (req, res) => {
    const body = z
      .object({ currentPassword: password, newPassword: password, confirmPassword: z.string() })
      .refine((b) => b.newPassword === b.confirmPassword, { message: 'Passwords do not match', path: ['confirmPassword'] })
      .parse(req.body);
    await auth.changePassword(ctx, actorOf(req), req.user!.sessionId, body.currentPassword, body.newPassword);
    res.json({ ok: true });
  }));

  // ------------------------------------------------------------- profile
  r.get('/me', ...authed, h(async (req, res) => {
    const { rows } = await ctx.db.query<any>('SELECT * FROM users WHERE id = $1', [req.user!.id]);
    const u = rows[0];
    res.json({
      id: u.id,
      email: u.email,
      firstName: u.first_name,
      lastName: u.last_name,
      emailVerified: Boolean(u.email_verified_at),
      country: u.country,
      phone: u.phone,
      timezone: u.timezone,
      expectedSalaryDay: u.expected_salary_day,
      expectedSalaryAmount: u.expected_salary_amount,
      kycStatus: u.kyc_status,
      notificationPrefs: u.notification_prefs,
      createdAt: u.created_at,
    });
  }));

  r.patch('/me', ...verified, h(async (req, res) => {
    const body = z
      .object({
        firstName: name.optional(),
        lastName: name.optional(),
        country: z.enum(SUPPORTED_COUNTRIES.map((c) => c.code) as [string, ...string[]]).optional(),
        phone: z.string().trim().max(20).optional(),
        expectedSalaryDay: z.number().int().min(1).max(31).nullable().optional(),
        expectedSalaryAmount: kobo.nullable().optional(),
        timezone: z.string().max(60).refine((tz) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } }, 'Unknown timezone').optional(),
      })
      .parse(req.body);
    const { rows } = await ctx.db.query<any>('SELECT * FROM users WHERE id = $1', [req.user!.id]);
    const u = rows[0];
    const locked = u.kyc_status !== 'not_started' && u.kyc_status !== 'action_required';
    if (locked && (body.firstName || body.lastName || (body.country && body.country !== u.country))) {
      throw new AppError(422, 'identity_locked', 'Your name and country are locked once identity verification has started.');
    }
    const country = body.country ?? u.country;
    if (body.phone !== undefined) {
      const rule = phoneRules[country ?? ''];
      if (!country) throw new AppError(422, 'country_required', 'Select your country first.');
      if (rule && !rule.test(body.phone)) throw new AppError(422, 'invalid_phone', 'Enter a valid phone number for your country, in international format (e.g. +2348012345678).');
    }
    await ctx.db.query(
      `UPDATE users SET first_name = COALESCE($2, first_name), last_name = COALESCE($3, last_name), country = COALESCE($4, country),
              phone = COALESCE($5, phone), timezone = COALESCE($6, timezone),
              expected_salary_day = CASE WHEN $7::boolean THEN $8::int ELSE expected_salary_day END,
              expected_salary_amount = CASE WHEN $9::boolean THEN $10::bigint ELSE expected_salary_amount END, updated_at = now()
        WHERE id = $1`,
      [
        u.id,
        body.firstName ?? null,
        body.lastName ?? null,
        body.country ?? null,
        body.phone ?? null,
        body.timezone ?? null,
        body.expectedSalaryDay !== undefined,
        body.expectedSalaryDay ?? null,
        body.expectedSalaryAmount !== undefined,
        body.expectedSalaryAmount ?? null,
      ],
    );
    await audit(ctx.db, actorOf(req), 'profile.updated', { type: 'user', id: u.id }, { fields: Object.keys(body) });
    res.json({ ok: true });
  }));

  r.patch('/me/notification-prefs', ...verified, h(async (req, res) => {
    const body = z
      .object({ email_salary_received: z.boolean(), email_split_summary: z.boolean(), email_receipts: z.boolean(), email_reminders: z.boolean() })
      .partial()
      .parse(req.body);
    await ctx.db.query('UPDATE users SET notification_prefs = notification_prefs || $2::jsonb WHERE id = $1', [req.user!.id, JSON.stringify(body)]);
    res.json({ ok: true });
  }));

  r.get('/me/sessions', ...authed, h(async (req, res) => {
    const { rows } = await ctx.db.query<any>(
      `SELECT id, ip, user_agent, created_at, last_seen_at FROM sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now() ORDER BY last_seen_at DESC`,
      [req.user!.id],
    );
    res.json(rows.map((s) => ({ id: s.id, ip: s.ip, userAgent: s.user_agent, createdAt: s.created_at, lastSeenAt: s.last_seen_at, current: s.id === req.user!.sessionId })));
  }));

  r.delete('/me/sessions/:id', ...authed, h(async (req, res) => {
    await ctx.db.query('UPDATE sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2', [uuid.parse(req.params.id), req.user!.id]);
    res.json({ ok: true });
  }));

  /** Data export (privacy): everything we hold about the user, PII masked where we only hold it encrypted. */
  r.get('/me/export', ...verified, sensitiveLimiter, h(async (req, res) => {
    const id = req.user!.id;
    const q = (sql: string) => ctx.db.query<any>(sql, [id]).then((r) => r.rows);
    const data = {
      exportedAt: new Date().toISOString(),
      profile: (await q('SELECT email, first_name, last_name, country, phone, timezone, expected_salary_day, expected_salary_amount, kyc_status, created_at FROM users WHERE id = $1'))[0],
      verification: await q('SELECT provider, country, id_type, id_last4, status, identity_status, liveness_status, created_at, approved_at FROM kyc_verifications WHERE user_id = $1'),
      salaryAccount: await q('SELECT account_number, account_name, bank_name, status, created_at FROM salary_accounts WHERE user_id = $1'),
      wallets: await q('SELECT name, category, target_amount, description, created_at, archived_at FROM wallets WHERE user_id = $1'),
      beneficiaries: await q('SELECT name, category, bank_name, account_last4, account_name, narration, created_at, archived_at FROM beneficiaries WHERE user_id = $1'),
      splitRules: await q('SELECT name, destination_type, method, fixed_amount, percent_bp, priority, status, created_at, deleted_at FROM split_rules WHERE user_id = $1'),
      transactions: await q('SELECT reference, type, status, amount, currency, description, source_label, destination_label, created_at FROM transactions WHERE user_id = $1 ORDER BY created_at'),
      notifications: await q('SELECT type, title, body, created_at FROM notifications WHERE user_id = $1 ORDER BY created_at'),
    };
    await audit(ctx.db, actorOf(req), 'privacy.data_exported', { type: 'user', id });
    res.setHeader('Content-Disposition', 'attachment; filename="paysplit-data-export.json"');
    res.json(data);
  }));

  // ------------------------------------------------------------- meta
  r.get('/meta', (_req, res) => {
    res.json({
      countries: SUPPORTED_COUNTRIES,
      walletCategories: dest.WALLET_CATEGORIES,
      beneficiaryCategories: dest.BENEFICIARY_CATEGORIES,
      passwordRules: auth.PASSWORD_RULES,
      currency: 'NGN',
      limits: { unverified: { maxPerTransfer: 0, dailyTransferLimit: 0 }, verified: { maxPerTransfer: config.TIER2_MAX_TRANSFER, dailyTransferLimit: config.TIER2_DAILY_TRANSFER_LIMIT } },
      providers: { payments: ctx.payments.name, paymentsSimulated: ctx.payments.simulated, email: ctx.email.name },
      sandbox: true,
    });
  });

  // ------------------------------------------------------------- KYC
  r.get('/kyc', ...verified, h(async (req, res) => res.json(await kycStatus(ctx, req.user!.id))));
  r.post('/kyc/identity', ...verified, kycLimiter, h(async (req, res) => {
    const body = z.object({ idType: z.enum(['bvn', 'nin']), idNumber: z.string().trim().regex(/^\d{11}$/, 'Must be 11 digits') }).parse(req.body);
    res.json(await submitIdentity(ctx, actorOf(req), body.idType, body.idNumber));
  }));
  r.post('/kyc/liveness', ...verified, kycLimiter, h(async (req, res) => {
    const body = z.object({ image: z.string().min(1000).max(3_000_000) }).parse(req.body);
    res.json(await submitLiveness(ctx, actorOf(req), body.image));
  }));

  // ------------------------------------------------------------- salary account & dashboard
  r.get('/salary-account', ...verified, h(async (req, res) => res.json(await getSalaryAccount(ctx, req.user!.id))));
  r.post('/salary-account/retry', ...verified, sensitiveLimiter, h(async (req, res) => {
    if (req.user!.kycStatus !== 'approved') throw new AppError(403, 'kyc_required', 'Complete identity verification first.');
    await enqueue(ctx.db, 'provision_salary_account', { userId: req.user!.id }, { dedupeKey: `provision:${req.user!.id}:${Date.now()}` });
    res.status(202).json({ ok: true });
  }));
  r.get('/dashboard', ...verified, h(async (req, res) => res.json(await dashboard(ctx, req.user!.id))));

  // ------------------------------------------------------------- wallets
  const walletBody = z.object({
    name: z.string().trim().min(1, 'Required').max(40),
    category: z.enum(dest.WALLET_CATEGORIES),
    targetAmount: kobo.nullable().optional(),
    description: z.string().trim().max(200).nullable().optional(),
  });
  r.get('/wallets', ...verified, h(async (req, res) => res.json(await dest.listWallets(ctx, req.user!.id))));
  r.post('/wallets', ...verified, h(async (req, res) => res.status(201).json(await dest.createWallet(ctx, actorOf(req), walletBody.parse(req.body)))));
  r.get('/wallets/:id', ...verified, h(async (req, res) => res.json(await dest.getWallet(ctx, req.user!.id, uuid.parse(req.params.id)))));
  r.patch('/wallets/:id', ...verified, h(async (req, res) => {
    await dest.updateWallet(ctx, actorOf(req), uuid.parse(req.params.id), walletBody.partial().parse(req.body));
    res.json({ ok: true });
  }));
  r.delete('/wallets/:id', ...verified, h(async (req, res) => {
    await dest.archiveWallet(ctx, actorOf(req), uuid.parse(req.params.id));
    res.json({ ok: true });
  }));
  r.post('/wallets/:id/move-to-salary', ...verified, sensitiveLimiter, idempotent(ctx, async (req) => {
    const { amount } = z.object({ amount: kobo }).parse(req.body);
    return { status: 201, body: await dest.moveToSalary(ctx, actorOf(req), uuid.parse(req.params.id), amount) };
  }));

  // ------------------------------------------------------------- banks & beneficiaries
  r.get('/banks', ...verified, h(async (_req, res) => res.json(await dest.listBanks(ctx))));
  r.get('/banks/resolve', ...verified, sensitiveLimiter, h(async (req, res) => {
    const q = z.object({ accountNumber: z.string().regex(/^\d{10}$/, 'Account number must be 10 digits'), bankCode: z.string().min(2).max(10) }).parse(req.query);
    res.json(await dest.resolveAccount(ctx, q.accountNumber, q.bankCode));
  }));
  const benBody = z.object({
    name: z.string().trim().min(1, 'Required').max(60),
    category: z.enum(dest.BENEFICIARY_CATEGORIES),
    bankCode: z.string().min(2).max(10),
    accountNumber: z.string().regex(/^\d{10}$/, 'Account number must be 10 digits'),
    narration: z.string().trim().max(60).nullable().optional(),
  });
  r.get('/beneficiaries', ...verified, h(async (req, res) => res.json(await dest.listBeneficiaries(ctx, req.user!.id))));
  r.post('/beneficiaries', ...verified, sensitiveLimiter, h(async (req, res) => res.status(201).json(await dest.createBeneficiary(ctx, actorOf(req), benBody.parse(req.body)))));
  r.get('/beneficiaries/:id', ...verified, h(async (req, res) => res.json(await dest.getBeneficiary(ctx, req.user!.id, uuid.parse(req.params.id)))));
  r.patch('/beneficiaries/:id', ...verified, h(async (req, res) => {
    await dest.updateBeneficiary(ctx, actorOf(req), uuid.parse(req.params.id), benBody.partial().parse(req.body));
    res.json({ ok: true });
  }));
  r.delete('/beneficiaries/:id', ...verified, h(async (req, res) => {
    await dest.archiveBeneficiary(ctx, actorOf(req), uuid.parse(req.params.id));
    res.json({ ok: true });
  }));

  // ------------------------------------------------------------- split rules
  const allocation = {
    method: z.enum(['fixed', 'percentage']),
    fixedAmount: kobo.nullable().optional(),
    percentBp: z.number().int().min(1).max(10_000).nullable().optional(),
    priority: z.number().int().min(1).max(10),
  };
  r.get('/rules', ...verified, h(async (req, res) => {
    const { status } = z.object({ status: z.enum(['active', 'paused', 'draft']).optional() }).parse(req.query);
    res.json(await rules.listRules(ctx, req.user!.id, status));
  }));
  r.post('/rules', ...verified, h(async (req, res) => {
    const body = z
      .object({ name: z.string().trim().min(1, 'Required').max(40), destinationType: z.enum(['wallet', 'beneficiary']), destinationId: uuid, activate: z.boolean().default(false), ...allocation })
      .parse(req.body);
    res.status(201).json(await rules.createRule(ctx, actorOf(req), body));
  }));
  r.post('/rules/preview', ...verified, h(async (req, res) => {
    const { amount } = z.object({ amount: kobo }).parse(req.body);
    res.json(await rules.previewRules(ctx, req.user!.id, amount));
  }));
  r.get('/rules/:id', ...verified, h(async (req, res) => res.json(await rules.getRule(ctx, req.user!.id, uuid.parse(req.params.id)))));
  r.patch('/rules/:id', ...verified, h(async (req, res) => {
    const body = z.object({ name: z.string().trim().min(1).max(40), ...allocation }).partial().parse(req.body);
    await rules.updateRule(ctx, actorOf(req), uuid.parse(req.params.id), body);
    res.json({ ok: true });
  }));
  r.post('/rules/:id/activate', ...verified, h(async (req, res) => {
    await rules.setRuleStatus(ctx, actorOf(req), uuid.parse(req.params.id), 'active');
    res.json({ ok: true });
  }));
  r.post('/rules/:id/pause', ...verified, h(async (req, res) => {
    await rules.setRuleStatus(ctx, actorOf(req), uuid.parse(req.params.id), 'paused');
    res.json({ ok: true });
  }));
  r.delete('/rules/:id', ...verified, h(async (req, res) => {
    await rules.deleteRule(ctx, actorOf(req), uuid.parse(req.params.id));
    res.json({ ok: true });
  }));

  // ------------------------------------------------------------- splits
  r.get('/splits', ...verified, h(async (req, res) => {
    const q = z.object({ page, pageSize }).parse(req.query);
    res.json(await splits.listExecutions(ctx, req.user!.id, q.page, q.pageSize));
  }));
  r.get('/splits/run-now', ...verified, h(async (req, res) => res.json(await splits.runNowPreview(ctx, req.user!.id))));
  r.post('/splits/run-now', ...verified, sensitiveLimiter, idempotent(ctx, async (req) => {
    const { receiptId } = z.object({ receiptId: uuid }).parse(req.body);
    return { status: 201, body: await splits.runNow(ctx, actorOf(req), receiptId) };
  }));
  r.get('/splits/:id', ...verified, h(async (req, res) => res.json(await splits.getExecution(ctx, req.user!.id, uuid.parse(req.params.id)))));

  // ------------------------------------------------------------- transactions, receipts, statements
  const txFilter = z.object({
    type: z.enum(['salary_credit', 'wallet_allocation', 'beneficiary_transfer', 'wallet_to_salary']).optional(),
    status: z.enum(['pending', 'success', 'failed', 'retrying', 'reversed']).optional(),
    walletId: uuid.optional(),
    beneficiaryId: uuid.optional(),
    from: isoDate.optional(),
    to: isoDate.optional(),
    q: z.string().trim().max(60).optional(),
    page,
    pageSize,
  });
  r.get('/transactions', ...verified, h(async (req, res) => res.json(await txs.listTransactions(ctx, req.user!.id, txFilter.parse(req.query)))));
  const period = z.object({ from: isoDate, to: isoDate }).refine((p) => p.from <= p.to, 'Start date must be before end date');
  r.get('/statements.csv', ...verified, h(async (req, res) => {
    const p = period.parse(req.query);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="paysplit-statement-${p.from}-to-${p.to}.csv"`);
    res.send(await txs.statementCsv(ctx, req.user!.id, p.from, p.to));
  }));
  r.get('/statements.pdf', ...verified, h(async (req, res) => {
    const p = period.parse(req.query);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="paysplit-statement-${p.from}-to-${p.to}.pdf"`);
    res.send(await txs.statementPdf(ctx, req.user!.id, p.from, p.to));
  }));
  r.get('/transactions/:id', ...verified, h(async (req, res) => res.json(await txs.getTransaction(ctx, req.user!.id, uuid.parse(req.params.id)))));
  r.get('/transactions/:id/receipt.pdf', ...verified, h(async (req, res) => {
    const pdf = await txs.receiptPdf(ctx, req.user!.id, uuid.parse(req.params.id));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="paysplit-receipt-${req.params.id}.pdf"`);
    res.send(pdf);
  }));

  // ------------------------------------------------------------- notifications
  r.get('/notifications', ...authed, h(async (req, res) => {
    const q = z.object({ page, pageSize, unread: z.enum(['true', 'false']).optional() }).parse(req.query);
    const { rows } = await ctx.db.query<any>(
      `SELECT *, COUNT(*) OVER()::int AS total FROM notifications WHERE user_id = $1 AND ($2::boolean IS NOT TRUE OR read_at IS NULL)
        ORDER BY created_at DESC LIMIT $3 OFFSET $4`,
      [req.user!.id, q.unread === 'true', q.pageSize, (q.page - 1) * q.pageSize],
    );
    const unread = await ctx.db.query<{ n: number }>('SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL', [req.user!.id]);
    res.json({
      total: rows[0]?.total ?? 0,
      unread: unread.rows[0].n,
      items: rows.map((n) => ({ id: n.id, type: n.type, severity: n.severity, title: n.title, body: n.body, link: n.link, read: Boolean(n.read_at), emailStatus: n.email_status, createdAt: n.created_at })),
    });
  }));
  r.post('/notifications/read-all', ...authed, h(async (req, res) => {
    await ctx.db.query('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [req.user!.id]);
    res.json({ ok: true });
  }));
  r.post('/notifications/:id/read', ...authed, h(async (req, res) => {
    await ctx.db.query('UPDATE notifications SET read_at = COALESCE(read_at, now()) WHERE id = $1 AND user_id = $2', [uuid.parse(req.params.id), req.user!.id]);
    res.json({ ok: true });
  }));

  // ------------------------------------------------------------- local development helpers
  if (!isProd) {
    // Captured emails include sign-in tokens, so this never exists in production.
    r.get('/dev/outbox', (_req, res) => {
      if (!(ctx.email instanceof OutboxEmailProvider)) throw notFound();
      res.json(ctx.email.messages.map((m) => ({ to: m.to.email, subject: m.subject, text: m.text, at: m.at })));
    });
  }
  {
    // Simulates an employer paying into the user's virtual account (simulator mode only).
    r.post('/dev/simulate-salary', ...verified, h(async (req, res) => {
      if (!(ctx.payments instanceof SimulatedPaymentProvider)) throw new AppError(400, 'not_simulator', 'Use the admin pay-in flow with the Paystack sandbox.');
      const { amount } = z.object({ amount: kobo }).parse(req.body);
      const acct = await getSalaryAccount(ctx, req.user!.id);
      if (!acct || acct.status !== 'active') throw new AppError(422, 'salary_account_required', 'Your salary account is not active yet.');
      const { rows } = await ctx.db.query<any>('SELECT provider_customer_code FROM salary_accounts WHERE user_id = $1', [req.user!.id]);
      ctx.payments.simulateVirtualAccountCredit(reference('SIMPAY'), amount, acct.accountNumber!, rows[0].provider_customer_code);
      res.status(202).json({ message: 'Salary credit simulated; the webhook will arrive in a moment.' });
    }));
  }

  void config;
  return r;
}
