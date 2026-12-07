import { buildApp } from './app.js';
import { buildProviders, type Ctx } from './context.js';
import { createDb } from './db/db.js';
import { config } from './lib/config.js';
import { captureError, flushErrors, initErrorTracking } from './lib/errorTracking.js';
import { logger } from './lib/logger.js';
import { SimulatedPaymentProvider } from './providers/payments/simulator.js';
import { ensureAdmin } from './services/auth.js';
import { handlePaymentEvent } from './services/webhooks.js';
import { startWorker } from './worker/worker.js';

async function main() {
  initErrorTracking();
  const db = await createDb({ url: config.DATABASE_URL, pgliteDir: config.PGLITE_DIR });
  const ctx: Ctx = { db, ...buildProviders(), now: () => new Date() };

  if (ctx.payments instanceof SimulatedPaymentProvider) {
    // Simulated webhooks go through the same pipeline as real ones.
    ctx.payments.deliver = async (event) => {
      await handlePaymentEvent(ctx, event, { event: event.kind, data: { reference: 'reference' in event ? event.reference : undefined } });
    };
    logger.warn('PAYSTACK_SECRET_KEY not set: using the in-process payment simulator (local development only)');
  }

  await ensureAdmin(ctx);
  const stopWorker = config.WORKER_ENABLED ? startWorker(ctx, config.WORKER_POLL_MS) : () => {};
  const app = buildApp(ctx);
  const server = app.listen(config.PORT, () => logger.info({ port: config.PORT, db: db.kind }, 'PaySplit API listening'));

  const shutdown = (signal: string) => {
    logger.info({ signal }, 'shutting down');
    stopWorker();
    server.close(() => void db.close().finally(() => process.exit(0)));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch(async (err) => {
  logger.fatal({ err }, 'failed to start');
  captureError(err);
  await flushErrors();
  process.exit(1);
});
