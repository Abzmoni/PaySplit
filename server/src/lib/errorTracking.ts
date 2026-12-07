import * as Sentry from '@sentry/node';
import { config } from './config.js';

/**
 * Error tracking (Sentry free tier). Off unless SENTRY_DSN is set, so local
 * runs and tests never send anything. Only unexpected errors are reported
 * (5xx, permanently failed jobs, crashes), and request bodies, cookies,
 * auth headers and user details are stripped first: no PII leaves the app.
 */
let enabled = false;

export function initErrorTracking() {
  if (!config.SENTRY_DSN || config.NODE_ENV === 'test') return;
  Sentry.init({
    dsn: config.SENTRY_DSN,
    environment: config.NODE_ENV,
    tracesSampleRate: 0,
    beforeSend(event) {
      if (event.request) {
        delete event.request.data;
        delete event.request.cookies;
        delete event.request.query_string;
        if (event.request.headers) {
          for (const h of Object.keys(event.request.headers)) {
            if (/cookie|authorization|idempotency|x-paystack-signature/i.test(h)) delete event.request.headers[h];
          }
        }
      }
      delete event.user;
      return event;
    },
  });
  enabled = true;
}

export function captureError(err: unknown, context?: Record<string, unknown>) {
  if (enabled) Sentry.captureException(err, context ? { extra: context } : undefined);
}

export async function flushErrors(timeoutMs = 2000) {
  if (enabled) await Sentry.flush(timeoutMs);
}
