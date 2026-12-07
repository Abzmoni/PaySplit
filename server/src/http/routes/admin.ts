import { Router } from 'express';
import { z } from 'zod';
import type { Ctx } from '../../context.js';
import { AppError } from '../../lib/errors.js';
import * as admin from '../../services/admin.js';
import * as auth from '../../services/auth.js';
import { audit } from '../../services/audit.js';
import { confirmPayIn, initiateAdminPayIn } from '../../services/payins.js';
import { runReconciliation } from '../../services/reconciliation.js';
import { getExecution } from '../../services/splits.js';
import { ADMIN_COOKIE, actorOf, authLimiter, cookieOptions, emailLimiter, h, idempotent, requireSession, sensitiveLimiter } from '../middleware.js';

const email = z.string().trim().toLowerCase().email().max(254);
const page = z.coerce.number().int().min(1).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(20);
const uuid = z.string().uuid();

/** Admin console API. Separate cookie (scoped to /api/admin) and role check on every route. */
export function adminRoutes(ctx: Ctx): Router {
  const r = Router();
  const adminOnly = requireSession(ctx, 'admin');

  r.post('/auth/login', authLimiter, h(async (req, res) => {
    const body = z.object({ email, password: z.string().min(1).max(128) }).parse(req.body);
    const { token } = await auth.login(ctx, { ...body, role: 'admin', ip: req.ip, userAgent: req.get('user-agent') });
    res.cookie(ADMIN_COOKIE, token, cookieOptions('/api/admin'));
    res.json({ user: await auth.sessionUser(ctx, token) });
  }));
  r.post('/auth/forgot-password', emailLimiter, h(async (req, res) => {
    await auth.forgotPassword(ctx, z.object({ email }).parse(req.body).email, 'admin');
    res.status(202).json({ message: 'If an admin account exists for that email, a reset link is on its way.' });
  }));
  r.post('/auth/reset-password', authLimiter, h(async (req, res) => {
    const b = z
      .object({ token: z.string().min(10).max(200), password: z.string().max(128), confirmPassword: z.string() })
      .refine((x) => x.password === x.confirmPassword, { message: 'Passwords do not match', path: ['confirmPassword'] })
      .parse(req.body);
    await auth.resetPassword(ctx, b.token, b.password);
    res.json({ ok: true });
  }));

  r.use(adminOnly);

  r.post('/auth/logout', h(async (req, res) => {
    await auth.logout(ctx, req.user!.sessionId);
    res.clearCookie(ADMIN_COOKIE, { path: '/api/admin' });
    res.json({ ok: true });
  }));
  r.get('/me', h(async (req, res) => {
    const { rows } = await ctx.db.query<any>('SELECT id, email, first_name, last_name, phone FROM users WHERE id = $1', [req.user!.id]);
    const u = rows[0];
    res.json({ id: u.id, email: u.email, firstName: u.first_name, lastName: u.last_name, phone: u.phone });
  }));
  r.patch('/me', h(async (req, res) => {
    const b = z
      .object({ firstName: z.string().trim().min(1).max(60), lastName: z.string().trim().min(1).max(60), phone: z.string().trim().regex(/^\+\d{8,15}$/, 'Use international format, e.g. +2348012345678') })
      .partial()
      .parse(req.body);
    await ctx.db.query('UPDATE users SET first_name = COALESCE($2, first_name), last_name = COALESCE($3, last_name), phone = COALESCE($4, phone), updated_at = now() WHERE id = $1', [
      req.user!.id,
      b.firstName ?? null,
      b.lastName ?? null,
      b.phone ?? null,
    ]);
    await audit(ctx.db, actorOf(req), 'admin.profile_updated', { type: 'user', id: req.user!.id }, { fields: Object.keys(b) });
    res.json({ ok: true });
  }));
  r.post('/auth/change-password', sensitiveLimiter, h(async (req, res) => {
    const b = z
      .object({ currentPassword: z.string().max(128), newPassword: z.string().max(128), confirmPassword: z.string() })
      .refine((x) => x.newPassword === x.confirmPassword, { message: 'Passwords do not match', path: ['confirmPassword'] })
      .parse(req.body);
    await auth.changePassword(ctx, actorOf(req), req.user!.sessionId, b.currentPassword, b.newPassword);
    res.json({ ok: true });
  }));

  r.get('/overview', h(async (_req, res) => res.json(await admin.overview(ctx))));
  r.get('/users', h(async (req, res) => {
    const q = z.object({ q: z.string().trim().max(60).optional(), page, pageSize }).parse(req.query);
    res.json(await admin.listUsers(ctx, q.q, q.page, q.pageSize));
  }));
  r.get('/users/:id', h(async (req, res) => {
    const id = uuid.parse(req.params.id);
    await audit(ctx.db, actorOf(req), 'admin.user_viewed', { type: 'user', id });
    res.json(await admin.userDetail(ctx, id));
  }));
  r.get('/salary-receipts', h(async (req, res) => {
    const f = z
      .object({ q: z.string().trim().max(60).optional(), status: z.enum(['unsplit', 'split', 'awaiting_eligibility', 'not_auto_split']).optional(), from: z.string().date().optional(), to: z.string().date().optional(), page, pageSize })
      .parse(req.query);
    res.json(await admin.listSalaryReceipts(ctx, f));
  }));

  r.get('/payins', h(async (req, res) => {
    const q = z.object({ page, pageSize }).parse(req.query);
    res.json(await admin.listPayIns(ctx, q.page, q.pageSize));
  }));
  r.post('/payins', sensitiveLimiter, idempotent(ctx, async (req) => {
    const b = z.object({ userId: uuid, amount: z.number().int().positive().max(100_000_000_00) }).parse(req.body);
    return { status: 201, body: await initiateAdminPayIn(ctx, actorOf(req), b.userId, b.amount) };
  }));
  r.get('/payins/:ref', h(async (req, res) => res.json(await admin.getPayIn(ctx, z.string().max(80).parse(req.params.ref)))));
  /** Checkout callback: confirm with the provider now rather than waiting for the webhook. */
  r.post('/payins/:ref/confirm', h(async (req, res) => {
    const ref = z.string().max(80).parse(req.params.ref);
    await admin.getPayIn(ctx, ref);
    const out = await confirmPayIn(ctx, ref);
    res.json(out);
  }));
  r.get('/splits/:id', h(async (req, res) => res.json(await getExecution(ctx, null, uuid.parse(req.params.id)))));

  r.get('/reconciliation', h(async (_req, res) => res.json(await admin.reconciliationRuns(ctx))));
  r.post('/reconciliation/run', sensitiveLimiter, h(async (req, res) => {
    await audit(ctx.db, actorOf(req), 'admin.reconciliation_run');
    res.json(await runReconciliation(ctx));
  }));
  r.get('/audit', h(async (req, res) => {
    const q = z.object({ page, pageSize, action: z.string().max(60).optional() }).parse(req.query);
    res.json(await admin.auditLog(ctx, q.page, q.pageSize, q.action));
  }));

  void AppError;
  return r;
}
