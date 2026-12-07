import express from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Ctx } from './context.js';
import { config } from './lib/config.js';
import { safeEqualHex, sha256 } from './lib/crypto.js';
import { logger } from './lib/logger.js';
import { errorHandler, h, sameOrigin } from './http/middleware.js';
import { userRoutes } from './http/routes/user.js';
import { adminRoutes } from './http/routes/admin.js';
import { handlePaymentEvent } from './services/webhooks.js';
import { drainOnce, tick } from './worker/worker.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export function buildApp(ctx: Ctx) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // behind Render's proxy: req.ip / req.protocol are the client's

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          imgSrc: ["'self'", 'data:', 'blob:'],
          mediaSrc: ["'self'", 'blob:'],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com'],
          scriptSrc: ["'self'"],
          connectSrc: ["'self'"],
          frameAncestors: ["'none'"],
          formAction: ["'self'"],
        },
      },
      crossOriginEmbedderPolicy: false,
    }),
  );
  app.use(
    pinoHttp({
      logger,
      autoLogging: { ignore: (req) => req.url === '/api/health' },
      customProps: (req) => ({ userId: (req as express.Request).user?.id }),
      serializers: { req: (r) => ({ method: r.method, url: r.url?.split('?')[0] }), res: (r) => ({ statusCode: r.statusCode }) },
    }),
  );

  // Webhooks need the exact raw bytes for signature verification.
  app.post(
    '/api/webhooks/paystack',
    express.raw({ type: '*/*', limit: '1mb' }),
    h(async (req, res) => {
      let event;
      try {
        event = ctx.payments.parseWebhook(req.body as Buffer, req.headers);
      } catch {
        logger.warn('rejected webhook with invalid signature');
        res.status(401).json({ error: { code: 'bad_signature', message: 'Invalid signature' } });
        return;
      }
      const raw = JSON.parse((req.body as Buffer).toString('utf8'));
      const result = await handlePaymentEvent(ctx, event, raw);
      res.json({ ok: true, result });
    }),
  );

  app.use(cookieParser());
  app.use('/api/kyc/liveness', express.json({ limit: '3mb' }));
  app.use(express.json({ limit: '100kb' }));
  app.use(sameOrigin());

  app.get('/api/health', h(async (_req, res) => {
    const started = Date.now();
    await ctx.db.query('SELECT 1');
    const jobs = await ctx.db.query<{ queued: number; failed: number }>(`SELECT COUNT(*) FILTER (WHERE status='queued')::int AS queued, COUNT(*) FILTER (WHERE status='failed')::int AS failed FROM jobs`);
    res.json({ status: 'ok', db: ctx.db.kind, dbLatencyMs: Date.now() - started, jobs: jobs.rows[0], providers: { payments: ctx.payments.name, email: ctx.email.name } });
  }));

  /** External cron ping (e.g. cron-job.org / GitHub Actions) so scheduled work runs even when a free host sleeps. */
  app.post('/api/internal/cron', h(async (req, res) => {
    const token = (req.get('authorization') ?? '').replace(/^Bearer /, '');
    if (!config.CRON_SECRET || !safeEqualHex(sha256(token), sha256(config.CRON_SECRET))) {
      res.status(401).json({ error: { code: 'unauthorized', message: 'Bad cron token' } });
      return;
    }
    await tick(ctx);
    let processed = 0;
    for (let i = 0; i < 5; i++) processed += await drainOnce(ctx, 20);
    res.json({ ok: true, processed });
  }));

  const openapiPath = [path.resolve(here, '../openapi.yaml'), path.resolve(here, '../../openapi.yaml')].find(existsSync);
  app.get('/api/openapi.yaml', (_req, res) => {
    if (!openapiPath) return res.status(404).end();
    res.type('text/yaml').send(readFileSync(openapiPath, 'utf8'));
  });

  app.use('/api/admin', adminRoutes(ctx));
  app.use('/api', userRoutes(ctx));
  app.use('/api', (_req, res) => res.status(404).json({ error: { code: 'not_found', message: 'Unknown API route.' } }));

  // Serve the built web app (single deployable). SPA fallback for client routes.
  const webDist = [path.resolve(here, '../../web/dist'), path.resolve(here, '../../../web/dist')].find(existsSync);
  if (webDist) {
    app.use(express.static(webDist, { index: false, maxAge: '1h', setHeaders: (res, p) => p.includes('/assets/') && res.setHeader('Cache-Control', 'public, max-age=31536000, immutable') }));
    app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(path.join(webDist, 'index.html')));
  }

  app.use(errorHandler);
  return app;
}
