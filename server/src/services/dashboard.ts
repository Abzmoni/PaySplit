import type { Ctx } from '../context.js';
import { nextExpectedDate, payCycleOf, todayIn } from '../domain/paycycle.js';
import { balancesOf } from './ledger.js';
import { getSalaryAccount } from './salaryAccount.js';
import { listWallets } from './destinations.js';
import { kycStatus } from './kyc.js';
import { txDto } from './transactions.js';

/**
 * One call for the dashboard. Every figure is derived from the ledger or
 * from transaction records; internal allocations are never counted as income.
 */
export async function dashboard(ctx: Ctx, userId: string) {
  const { rows: u } = await ctx.db.query<any>('SELECT * FROM users WHERE id = $1', [userId]);
  const user = u[0];
  const now = ctx.now();
  const cycle = payCycleOf(now, user.timezone);

  const [account, wallets, kyc] = await Promise.all([getSalaryAccount(ctx, userId), listWallets(ctx, userId), kycStatus(ctx, userId)]);

  const period = await ctx.db.query<any>(
    `SELECT COALESCE(SUM(amount) FILTER (WHERE type='salary_credit' AND status='success'),0)::bigint AS received,
            COALESCE(SUM(amount) FILTER (WHERE type='wallet_allocation' AND status='success'),0)::bigint AS to_wallets,
            COALESCE(SUM(amount) FILTER (WHERE type='beneficiary_transfer' AND status='success'),0)::bigint AS to_beneficiaries,
            COALESCE(SUM(amount) FILTER (WHERE type='beneficiary_transfer' AND status IN ('pending','retrying')),0)::bigint AS pending
       FROM transactions t WHERE user_id = $1 AND EXISTS (
         SELECT 1 FROM salary_receipts r WHERE r.id = t.salary_receipt_id AND r.pay_cycle = $2)`,
    [userId, cycle],
  );
  const p = period.rows[0];

  // Six-month trend for the chart (by pay cycle).
  const trend = await ctx.db.query<any>(
    `SELECT r.pay_cycle,
            COALESCE(SUM(t.amount) FILTER (WHERE t.type='salary_credit' AND t.status='success'),0)::bigint AS received,
            COALESCE(SUM(t.amount) FILTER (WHERE t.type IN ('wallet_allocation','beneficiary_transfer') AND t.status='success'),0)::bigint AS allocated,
            COALESCE(SUM(t.amount) FILTER (WHERE t.type='wallet_allocation' AND t.status='success'),0)::bigint AS to_wallets,
            COALESCE(SUM(t.amount) FILTER (WHERE t.type='beneficiary_transfer' AND t.status='success'),0)::bigint AS to_beneficiaries
       FROM salary_receipts r JOIN transactions t ON t.salary_receipt_id = r.id
      WHERE r.user_id = $1 GROUP BY r.pay_cycle ORDER BY r.pay_cycle DESC LIMIT 6`,
    [userId],
  );

  const recent = await ctx.db.query<any>('SELECT * FROM transactions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 6', [userId]);
  const lastExec = await ctx.db.query<any>('SELECT id, reference, status, base_amount, created_at, trigger FROM split_executions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1', [userId]);
  const unsplit = await ctx.db.query<any>(
    `SELECT COUNT(*)::int AS n FROM salary_receipts r WHERE r.user_id = $1 AND r.split_status IN ('unsplit','awaiting_eligibility','not_auto_split')
       AND NOT EXISTS (SELECT 1 FROM split_executions e WHERE e.salary_receipt_id = r.id)`,
    [userId],
  );
  const receivedThisCycle = await ctx.db.query('SELECT 1 FROM salary_receipts WHERE user_id = $1 AND pay_cycle = $2 LIMIT 1', [userId, cycle]);
  const activeRules = await ctx.db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM split_rules WHERE user_id = $1 AND status = 'active' AND deleted_at IS NULL`, [userId]);

  const expected = user.expected_salary_day ? nextExpectedDate(user.expected_salary_day, now, user.timezone) : null;
  const today = todayIn(now, user.timezone);
  const walletTotal = wallets.reduce((s, w) => s + w.balance, 0);

  return {
    user: { firstName: user.first_name, lastName: user.last_name, emailVerified: Boolean(user.email_verified_at), timezone: user.timezone },
    onboarding: {
      emailVerified: Boolean(user.email_verified_at),
      profileComplete: Boolean(user.country && user.phone),
      kycStatus: user.kyc_status,
      salaryAccountStatus: account?.status ?? 'not_started',
      salaryDaySet: Boolean(user.expected_salary_day),
      hasWallet: wallets.length > 0,
      hasActiveRule: activeRules.rows[0].n > 0,
    },
    kyc: { status: kyc.status, regionSupported: kyc.regionSupported },
    salaryAccount: account,
    period: {
      label: cycle,
      salaryReceived: p.received,
      allocatedToWallets: p.to_wallets,
      sentToBeneficiaries: p.to_beneficiaries,
      pendingTransfers: p.pending,
      totalAllocated: p.to_wallets + p.to_beneficiaries,
    },
    walletTotal,
    wallets,
    expectedSalary: expected && {
      date: expected,
      isToday: expected === today,
      // Clearly an estimate: becomes "awaited" if the day passes with no payment this cycle.
      status: receivedThisCycle.rows[0] ? 'received_this_cycle' : expected < today ? 'awaited' : 'expected',
      amount: user.expected_salary_amount,
    },
    lastExecution: lastExec.rows[0] ?? null,
    runNowAvailable: unsplit.rows[0].n > 0 && user.kyc_status === 'approved',
    trend: trend.rows.reverse().map((r) => ({ cycle: r.pay_cycle, received: r.received, allocated: r.allocated, toWallets: r.to_wallets, toBeneficiaries: r.to_beneficiaries })),
    activeRuleCount: activeRules.rows[0].n,
    recentTransactions: recent.rows.map(txDto),
  };
}

export { balancesOf };
