import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { ZodError, type ZodTypeAny, type z } from 'zod';
import type { Ctx } from '../context.js';
import { config, isProd } from '../lib/config.js';
import { sha256 } from '../lib/crypto.js';
import { AppError, forbidden, unauthorized } from '../lib/errors.js';
import { captureError } from '../lib/errorTracking.js';
import { logger } from '../lib/logger.js';
import { sessionUser, type SessionUser } from '../services/auth.js';
import type { Actor } from '../services/audit.js';

declare module 'express-serve-static-core' {
  interface Request {
    user?: SessionUser;
    rawBody?: Buffer;
  }
}

export const USER_COOKIE = 'ps_sid';
export const ADMIN_COOKIE = 'ps_admin';

export function cookieOptions(path = '/') {
  return { httpOnly: true, secure: isProd, sameSite: 'lax' as const, path, maxAge: config.SESSION_TTL_HOURS * 3600_000 };
}

/** async handler wrapper so thrown errors reach the error middleware */
export const h =
  (fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req, res).catch(next);
  };

export function parse<S extends ZodTypeAny>(schema: S, data: unknown): z.infer<S> {
  return schema.parse(data);
}

export const actorOf = (req: Request): Actor & { id: string } => ({ id: req.user!.id, role: req.user!.role, ip: req.ip });

export function requireSession(ctx: Ctx, role: 'user' | 'admin'): RequestHandler {
  const cookie = role === 'admin' ? ADMIN_COOKIE : USER_COOKIE;
  return (req, _res, next) => {
    sessionUser(ctx, req.cookies?.[cookie])
      .then((user) => {
        if (!user) return next(unauthorized());
        if (user.role !== role) return next(forbidden());
        req.user = user;
        next();
      })
      .catch(next);
  };
}

export const requireVerifiedEmail: RequestHandler = (req, _res, next) => {
  if (!req.user?.emailVerified) return next(new AppError(403, 'email_unverified', 'Verify your email address to continue.'));
  next();
};

/**
 * CSRF defence in depth: session cookies are SameSite=Lax, and every
 * state-changing request must come from our own origin.
 */
export function sameOrigin(): RequestHandler {
  const allowed = new Set([new URL(config.APP_URL).origin]);
  return (req, _res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.path.startsWith('/api/webhooks') || req.path.startsWith('/api/internal')) return next();
    const origin = req.get('origin') ?? (req.get('referer') ? new URL(req.get('referer')!).origin : undefined);
    const self = `${req.protocol}://${req.get('host')}`;
    if (!origin || (!allowed.has(origin) && origin !== self)) {
      return next(new AppError(403, 'bad_origin', 'Request origin not allowed.'));
    }
    next();
  };
}

const limiter = (windowMs: number, limit: number, message: string) =>
  rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: () => config.NODE_ENV === 'test',
    handler: (_req, res) => res.status(429).json({ error: { code: 'rate_limited', message } }),
  });

export const authLimiter = limiter(15 * 60_000, 20, 'Too many attempts. Please wait a few minutes and try again.');
export const emailLimiter = limiter(60 * 60_000, 6, 'Too many emails requested. Please try again later.');
export const sensitiveLimiter = limiter(60_000, 20, 'Too many requests. Slow down and try again.');
export const kycLimiter = limiter(60 * 60_000, 15, 'Too many verification attempts. Please try again later.');

/**
 * Idempotency-Key support for money-moving POSTs. The first response is
 * stored and replayed for retries with the same key; the same key with a
 * different body is rejected.
 */
export function idempotent(ctx: Ctx, run: (req: Request) => Promise<{ status: number; body: unknown }>): RequestHandler {
  return h(async (req, res) => {
    const key = req.get('idempotency-key');
    if (!key || key.length > 100) throw new AppError(400, 'idempotency_key_required', 'An Idempotency-Key header is required for this request.');
    const userId = req.user!.id;
    const hash = sha256(`${req.method} ${req.originalUrl} ${JSON.stringify(req.body ?? {})}`);
    const ins = await ctx.db.query(`INSERT INTO idempotency_keys (user_id, key, request_hash) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [userId, key, hash]);
    if (ins.rowCount === 0) {
      const { rows } = await ctx.db.query<any>('SELECT * FROM idempotency_keys WHERE user_id = $1 AND key = $2', [userId, key]);
      const prior = rows[0];
      if (prior.request_hash !== hash) throw new AppError(422, 'idempotency_key_reused', 'This Idempotency-Key was used for a different request.');
      if (prior.status_code == null) throw new AppError(409, 'request_in_progress', 'This request is already being processed.');
      res.setHeader('Idempotent-Replayed', 'true');
      res.status(prior.status_code).json(prior.response);
      return;
    }
    try {
      const out = await run(req);
      await ctx.db.query('UPDATE idempotency_keys SET status_code = $3, response = $4 WHERE user_id = $1 AND key = $2', [userId, key, out.status, JSON.stringify(out.body)]);
      res.status(out.status).json(out.body);
    } catch (err) {
      // Let the client retry the same key after a failure that changed nothing.
      await ctx.db.query('DELETE FROM idempotency_keys WHERE user_id = $1 AND key = $2', [userId, key]);
      throw err;
    }
  });
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  if (err instanceof ZodError) {
    const fields = err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    res.status(400).json({ error: { code: 'validation_error', message: fields[0]?.message ?? 'Invalid input', fields } });
    return;
  }
  if (err instanceof AppError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    return;
  }
  if ((err as any)?.type === 'entity.too.large') {
    res.status(413).json({ error: { code: 'payload_too_large', message: 'The upload is too large.' } });
    return;
  }
  if ((err as any)?.type === 'entity.parse.failed') {
    res.status(400).json({ error: { code: 'bad_json', message: 'Malformed JSON body.' } });
    return;
  }
  logger.error({ err, path: req.path }, 'unhandled error');
  captureError(err, { path: req.path, method: req.method });
  res.status(500).json({ error: { code: 'internal_error', message: 'Something went wrong on our side. Please try again.' } });
}
