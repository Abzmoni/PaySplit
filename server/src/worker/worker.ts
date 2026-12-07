import type { Ctx } from '../context.js';
import { addDays, expectedDateIn, nextExpectedDate, payCycleOf, todayIn, zonedParts } from '../domain/paycycle.js';
import { captureError } from '../lib/errorTracking.js';
import { logger } from '../lib/logger.js';
import { formatMinor } from '../lib/money.js';
import { backoffMs, enqueue } from '../services/jobs.js';
import { notify, sendEmailJob } from '../services/notifications.js';
import { runReconciliation } from '../services/reconciliation.js';
import { provisionSalaryAccount } from '../services/salaryAccount.js';
import { executeSplit } from '../services/splits.js';
import { processTransfer, reconcileTransfer } from '../services/transfers.js';
import { confirmPayIn } from '../services/payins.js';

type Handler = (ctx: Ctx, payload: any) => Promise<void>;

const handlers: Record<string, Handler> = {
  execute_split: async (ctx, p) => {
    await executeSplit(ctx, { receiptId: p.receiptId, trigger: p.trigger ?? 'automatic' });
  },
  process_transfer: (ctx, p) => processTransfer(ctx, p.transactionId),
  reconcile_transfer: (ctx, p) => reconcileTransfer(ctx, p.transactionId),
  provision_salary_account: (ctx, p) => provisionSalaryAccount(ctx, p.userId),
  send_email: sendEmailJob,
  confirm_payin: async (ctx, p) => {
    await confirmPayIn(ctx, p.reference);
  },
  cron_daily: (ctx, p) => dailyChecks(ctx, p.date),
  cron_monthly: (ctx, p) => monthlySummaries(ctx, p.cycle),
  cron_reconcile: async (ctx) => {
    await runReconciliation(ctx);
  },
};

/**
 * Claims due jobs with FOR UPDATE SKIP LOCKED, so several app instances can
 * run workers without ever processing the same job twice.
 */
export async function drainOnce(ctx: Ctx, limit = 10): Promise<number> {
  // Recover jobs whose worker died mid-run.
  await ctx.db.query(`UPDATE jobs SET status = 'queued', locked_at = NULL WHERE status = 'running' AND locked_at < now() - interval '5 minutes'`);
  const { rows: jobs } = await ctx.db.query<any>(
    `UPDATE jobs SET status = 'running', locked_at = now(), attempts = attempts + 1, updated_at = now()
      WHERE id IN (SELECT id FROM jobs WHERE status = 'queued' AND run_at <= $1 ORDER BY run_at LIMIT $2 FOR UPDATE SKIP LOCKED)
      RETURNING *`,
    [ctx.now(), limit],
  );
  for (const job of jobs) {
    const handler = handlers[job.type];
    try {
      if (!handler) throw new Error(`no handler for job type ${job.type}`);
      await handler(ctx, job.payload);
      await ctx.db.query(`UPDATE jobs SET status = 'done', locked_at = NULL, last_error = NULL, updated_at = now() WHERE id = $1`, [job.id]);
    } catch (err) {
      const message = (err as Error).message?.slice(0, 500) ?? 'error';
      const final = job.attempts >= job.max_attempts;
      await ctx.db.query(`UPDATE jobs SET status = $2, locked_at = NULL, last_error = $3, run_at = $4, updated_at = now() WHERE id = $1`, [
        job.id,
        final ? 'failed' : 'queued',
        message,
        new Date(ctx.now().getTime() + backoffMs(job.attempts)),
      ]);
      logger[final ? 'error' : 'warn']({ jobId: job.id, type: job.type, attempts: job.attempts, err: message }, final ? 'job failed permanently' : 'job failed, will retry');
      if (final) captureError(err, { jobId: job.id, type: job.type, attempts: job.attempts });
    }
  }
  return jobs.length;
}

/**
 * Time-based work. Enqueued with period-scoped dedupe keys, so ticking more
 * often (or from several instances, or after downtime) never duplicates a run,
 * and a missed period is caught up on the next tick.
 */
export async function tick(ctx: Ctx): Promise<void> {
  const now = ctx.now();
  const date = todayIn(now, 'Africa/Lagos');
  const hour = now.toISOString().slice(0, 13);
  await enqueue(ctx.db, 'cron_daily', { date }, { dedupeKey: `cron:daily:${date}` });
  await enqueue(ctx.db, 'cron_reconcile', {}, { dedupeKey: `cron:reconcile:${hour}`, maxAttempts: 2 });
  const { day } = zonedParts(now, 'Africa/Lagos');
  if (day === 1) {
    const prev = payCycleOf(new Date(now.getTime() - 2 * 86400_000), 'Africa/Lagos');
    await enqueue(ctx.db, 'cron_monthly', { cycle: prev }, { dedupeKey: `cron:monthly:${prev}` });
  }
  // Catch-up: receipts that were waiting on KYC and are now eligible.
  const waiting = await ctx.db.query<{ id: string; user_id: string }>(
    `SELECT r.id, r.user_id FROM salary_receipts r JOIN users u ON u.id = r.user_id JOIN salary_accounts sa ON sa.id = r.salary_account_id
      WHERE r.split_status = 'awaiting_eligibility' AND u.kyc_status = 'approved' AND sa.status = 'active'
        AND NOT EXISTS (SELECT 1 FROM split_executions e WHERE e.salary_receipt_id = r.id) LIMIT 50`,
  );
  for (const r of waiting.rows) await enqueue(ctx.db, 'execute_split', { receiptId: r.id, trigger: 'automatic' }, { dedupeKey: `split:${r.id}:eligible` });
}

/** Upcoming-split reminders and "salary still awaited" notices. */
async function dailyChecks(ctx: Ctx, date: string): Promise<void> {
  const { rows: users } = await ctx.db.query<any>(`SELECT id, timezone, expected_salary_day FROM users WHERE role = 'user' AND expected_salary_day IS NOT NULL`);
  for (const u of users) {
    const now = ctx.now();
    const next = nextExpectedDate(u.expected_salary_day, now, u.timezone);
    const today = todayIn(now, u.timezone);
    const rules = await ctx.db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM split_rules WHERE user_id = $1 AND status = 'active' AND deleted_at IS NULL`, [u.id]);
    if (next === addDays(today, 1) && rules.rows[0].n > 0) {
      await notify(ctx.db, {
        userId: u.id,
        type: 'split_upcoming',
        title: 'Salary expected tomorrow',
        body: `Your salary is expected on ${next}. When it arrives, your ${rules.rows[0].n} active rule(s) will run automatically.`,
        link: '/rules',
        dedupeKey: `upcoming:${u.id}:${next}`,
        email: { subject: 'Your PaySplit split runs when salary arrives tomorrow', pref: 'email_reminders' },
      });
    }
    // Expected date was yesterday and nothing has arrived this cycle.
    const cycle = payCycleOf(now, u.timezone);
    const zp = zonedParts(now, u.timezone);
    const thisMonthExpected = expectedDateIn(zp.year, zp.month, u.expected_salary_day);
    if (today > thisMonthExpected) {
      const got = await ctx.db.query('SELECT 1 FROM salary_receipts WHERE user_id = $1 AND pay_cycle = $2 LIMIT 1', [u.id, cycle]);
      if (!got.rows[0]) {
        await notify(ctx.db, {
          userId: u.id,
          type: 'salary_awaited',
          severity: 'warning',
          title: 'Salary not received yet',
          body: 'Your expected salary date has passed and no salary has arrived this month. Nothing has been split. If your payroll date changed, update it in Settings.',
          link: '/settings',
          dedupeKey: `awaited:${u.id}:${cycle}`,
        });
      }
    }
  }
  logger.info({ date, users: users.length }, 'daily checks done');
}

async function monthlySummaries(ctx: Ctx, cycle: string): Promise<void> {
  const { rows } = await ctx.db.query<any>(
    `SELECT r.user_id,
            COALESCE(SUM(t.amount) FILTER (WHERE t.type='salary_credit' AND t.status='success'),0)::bigint AS received,
            COALESCE(SUM(t.amount) FILTER (WHERE t.type='wallet_allocation' AND t.status='success'),0)::bigint AS to_wallets,
            COALESCE(SUM(t.amount) FILTER (WHERE t.type='beneficiary_transfer' AND t.status='success'),0)::bigint AS to_beneficiaries
       FROM salary_receipts r JOIN transactions t ON t.salary_receipt_id = r.id WHERE r.pay_cycle = $1 GROUP BY r.user_id`,
    [cycle],
  );
  for (const s of rows) {
    await notify(ctx.db, {
      userId: s.user_id,
      type: 'monthly_summary',
      title: `Your ${cycle} split summary`,
      body: `Salary received: ${formatMinor(s.received)}. Saved to wallets: ${formatMinor(s.to_wallets)}. Sent to beneficiaries: ${formatMinor(s.to_beneficiaries)}. Download your statement any time from Transactions.`,
      link: '/transactions',
      dedupeKey: `monthly:${s.user_id}:${cycle}`,
      email: { subject: `PaySplit summary for ${cycle}`, pref: 'email_split_summary' },
    });
  }
}

export function startWorker(ctx: Ctx, pollMs: number): () => void {
  let stopped = false;
  let lastTick = 0;
  const loop = async () => {
    while (!stopped) {
      try {
        if (Date.now() - lastTick > 60_000) {
          lastTick = Date.now();
          await tick(ctx);
        }
        const n = await drainOnce(ctx);
        if (n > 0) continue;
      } catch (err) {
        logger.error({ err: (err as Error).message }, 'worker loop error');
      }
      await new Promise((r) => setTimeout(r, pollMs));
    }
  };
  void loop();
  logger.info({ pollMs }, 'worker started');
  return () => {
    stopped = true;
  };
}
