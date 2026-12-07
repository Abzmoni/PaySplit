import pino from 'pino';

/**
 * Structured JSON logs. PII and secrets are redacted at the logger so a
 * careless log line cannot leak them.
 */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === 'test' ? 'silent' : 'info'),
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.headers["x-paystack-signature"]',
      'res.headers["set-cookie"]',
      '*.password',
      '*.password_hash',
      '*.bvn',
      '*.nin',
      '*.idNumber',
      '*.accountNumber',
      '*.account_number',
      '*.image',
      '*.token',
      '*.secret',
    ],
    censor: '[redacted]',
  },
  base: { service: 'paysplit-api' },
});
