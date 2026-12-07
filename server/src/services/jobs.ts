import type { Queryable } from '../db/db.js';

/**
 * Durable job queue in Postgres (transactional outbox). Jobs are enqueued in
 * the same transaction as the state change that needs them, so a crash can
 * never lose or duplicate follow-up work. `dedupeKey` makes enqueueing
 * idempotent.
 */
export type JobType =
  | 'execute_split'
  | 'process_transfer'
  | 'reconcile_transfer'
  | 'provision_salary_account'
  | 'send_email'
  | 'confirm_payin'
  | 'cron_daily'
  | 'cron_monthly'
  | 'cron_reconcile';

export async function enqueue(
  q: Queryable,
  type: JobType,
  payload: Record<string, unknown>,
  opts: { dedupeKey?: string; runAt?: Date; maxAttempts?: number } = {},
): Promise<boolean> {
  const r = await q.query(
    `INSERT INTO jobs (type, payload, dedupe_key, run_at, max_attempts)
     VALUES ($1, $2, $3, COALESCE($4, now()), $5)
     ON CONFLICT (dedupe_key) DO NOTHING`,
    [type, JSON.stringify(payload), opts.dedupeKey ?? null, opts.runAt ?? null, opts.maxAttempts ?? 8],
  );
  return r.rowCount > 0;
}

export function backoffMs(attempt: number): number {
  // 10s, 30s, 1.5m, 4.5m ... capped at 1h, with jitter.
  const base = Math.min(3600_000, 10_000 * 3 ** Math.max(0, attempt - 1));
  return Math.round(base * (0.8 + Math.random() * 0.4));
}
