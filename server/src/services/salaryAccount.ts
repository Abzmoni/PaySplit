import type { Ctx } from '../context.js';
import type { Queryable } from '../db/db.js';
import { ProviderError } from '../lib/errors.js';
import { audit, SYSTEM } from './audit.js';
import { createAccount, balanceOf } from './ledger.js';
import { notify } from './notifications.js';

/** Worker handler: provision the dedicated virtual salary account after KYC. */
export async function provisionSalaryAccount(ctx: Ctx, userId: string): Promise<void> {
  const { rows: users } = await ctx.db.query<any>('SELECT * FROM users WHERE id = $1', [userId]);
  const user = users[0];
  if (!user || user.kyc_status !== 'approved') return; // not eligible (yet)

  // Create the local record and its ledger account first, once.
  await ctx.db.tx(async (q) => {
    const existing = await q.query('SELECT 1 FROM salary_accounts WHERE user_id = $1', [userId]);
    if (existing.rows[0]) return;
    const ledgerId = await createAccount(q, { code: `user:${userId}:salary`, userId, kind: 'salary' });
    await q.query(`INSERT INTO salary_accounts (user_id, ledger_account_id, provider, status) VALUES ($1,$2,$3,'pending')`, [userId, ledgerId, ctx.payments.name]);
  });
  const { rows } = await ctx.db.query<any>('SELECT * FROM salary_accounts WHERE user_id = $1', [userId]);
  const acct = rows[0];
  if (acct.status === 'active') return;

  try {
    const r = await ctx.payments.provisionVirtualAccount({ email: user.email, firstName: user.first_name, lastName: user.last_name, phone: user.phone });
    await ctx.db.tx(async (q) => {
      await q.query(
        `UPDATE salary_accounts SET status = $2, account_number = $3, account_name = $4, bank_name = $5,
                provider_customer_code = $6, provider_account_id = $7, failure_reason = NULL, updated_at = now() WHERE id = $1`,
        [acct.id, r.status, r.accountNumber ?? null, r.accountName ?? null, r.bankName ?? null, r.customerCode, r.providerAccountId ?? null],
      );
      await audit(q, SYSTEM, 'salary_account.provisioned', { type: 'user', id: userId }, { status: r.status, provider: ctx.payments.name });
      if (r.status === 'active') await accountReadyNotice(q, userId, acct.id);
    });
  } catch (err) {
    const definitive = err instanceof ProviderError && err.definitive;
    await ctx.db.query(`UPDATE salary_accounts SET status = $2, failure_reason = $3, updated_at = now() WHERE id = $1`, [
      acct.id,
      definitive ? 'failed' : 'pending',
      (err as Error).message.slice(0, 300),
    ]);
    if (definitive) {
      await notify(ctx.db, {
        userId,
        type: 'salary_account',
        severity: 'error',
        title: 'We could not create your salary account',
        body: 'Our banking partner could not create your salary account. Our team has been alerted; you can retry from your dashboard.',
        dedupeKey: `salary-account-failed:${acct.id}`,
      });
      return;
    }
    throw err; // unknown outcome: retry via the job queue
  }
}

async function accountReadyNotice(q: Queryable, userId: string, accountId: string) {
  await notify(q, {
    userId,
    type: 'salary_account',
    severity: 'success',
    title: 'Your salary account is ready',
    body: 'Share your PaySplit salary account details with your employer. Salary paid into it is split automatically by your rules.',
    link: '/dashboard',
    dedupeKey: `salary-account-ready:${accountId}`,
    email: { subject: 'Your PaySplit salary account is ready' },
  });
}

/** Webhook: provider finished assigning a virtual account asynchronously. */
export async function onVirtualAccountAssigned(ctx: Ctx, e: { customerCode: string; accountNumber: string; accountName: string; bankName: string; providerAccountId?: string }) {
  await ctx.db.tx(async (q) => {
    const { rows } = await q.query<any>(
      `UPDATE salary_accounts SET status = 'active', account_number = $2, account_name = $3, bank_name = $4, provider_account_id = COALESCE($5, provider_account_id), failure_reason = NULL, updated_at = now()
        WHERE provider_customer_code = $1 AND status <> 'active' RETURNING id, user_id`,
      [e.customerCode, e.accountNumber, e.accountName, e.bankName, e.providerAccountId ?? null],
    );
    if (rows[0]) await accountReadyNotice(q, rows[0].user_id, rows[0].id);
  });
}

export async function onVirtualAccountFailed(ctx: Ctx, e: { customerCode: string; reason?: string }) {
  await ctx.db.query(`UPDATE salary_accounts SET status = 'failed', failure_reason = $2, updated_at = now() WHERE provider_customer_code = $1 AND status <> 'active'`, [
    e.customerCode,
    e.reason ?? 'Provider could not assign an account',
  ]);
}

export async function getSalaryAccount(ctx: Ctx, userId: string) {
  const { rows } = await ctx.db.query<any>('SELECT * FROM salary_accounts WHERE user_id = $1', [userId]);
  const a = rows[0];
  if (!a) return null;
  const balance = await balanceOf(ctx.db, a.ledger_account_id);
  const held = await ctx.db.query<{ s: number }>(
    `SELECT COALESCE(SUM(amount),0)::bigint AS s FROM transactions WHERE user_id = $1 AND type = 'beneficiary_transfer' AND status IN ('pending','retrying')`,
    [userId],
  );
  return {
    id: a.id,
    status: a.status as 'pending' | 'active' | 'failed',
    accountNumber: a.account_number,
    accountName: a.account_name,
    bankName: a.bank_name,
    currency: a.currency,
    provider: a.provider,
    failureReason: a.status === 'failed' ? 'Our banking partner could not create your account.' : null,
    /** Available to split or move: pending transfers are already held out. */
    balance,
    pendingOutgoing: held.rows[0].s,
  };
}
