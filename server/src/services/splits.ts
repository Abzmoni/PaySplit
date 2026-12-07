import type { Ctx } from '../context.js';
import type { Queryable } from '../db/db.js';
import { planAllocation } from '../domain/allocation.js';
import { reference } from '../lib/crypto.js';
import { AppError, kycRequired, notFound } from '../lib/errors.js';
import { formatMinor } from '../lib/money.js';
import { audit, SYSTEM, type Actor } from './audit.js';
import { enqueue } from './jobs.js';
import { accountId, balanceOf, move, SYS } from './ledger.js';
import { notify } from './notifications.js';
import { toRuleInput } from './rules.js';
import { config } from '../lib/config.js';

/** Tier limits for a verified user: per-transfer cap and what's left of the rolling 24-hour allowance. */
export async function transferLimits(q: Queryable, userId: string, now: Date) {
  const since = new Date(now.getTime() - 24 * 3600_000);
  const { rows } = await q.query<{ used: number }>(
    `SELECT COALESCE(SUM(amount),0)::bigint AS used FROM transactions
      WHERE user_id = $1 AND type = 'beneficiary_transfer' AND status IN ('success','pending','retrying') AND created_at > $2`,
    [userId, since],
  );
  const used = Number(rows[0].used);
  return { maxPerTransfer: config.TIER2_MAX_TRANSFER, externalBudget: Math.max(0, config.TIER2_DAILY_TRANSFER_LIMIT - used), dailyLimit: config.TIER2_DAILY_TRANSFER_LIMIT, usedToday: used };
}

export type Trigger = 'automatic' | 'manual' | 'admin';
export type ExecutionStatus = 'pending' | 'successful' | 'partially_completed' | 'failed';

const SPLITTABLE = `('unsplit','awaiting_eligibility','not_auto_split')`;

async function activeRules(q: Queryable, userId: string) {
  const { rows } = await q.query<any>(
    `SELECT r.*, COALESCE(w.name, b.name) AS destination_name, w.ledger_account_id AS wallet_ledger_id
       FROM split_rules r LEFT JOIN wallets w ON w.id = r.wallet_id LEFT JOIN beneficiaries b ON b.id = r.beneficiary_id
      WHERE r.user_id = $1 AND r.status = 'active' AND r.deleted_at IS NULL
        AND w.archived_at IS NULL AND b.archived_at IS NULL`,
    [userId],
  );
  return rows;
}

/**
 * Execute a split for one confirmed salary receipt.
 *
 * Guarantees, in one DB transaction:
 *  - a per-user row lock serialises every split for the user;
 *  - a receipt is split at most once (UNIQUE split_executions.salary_receipt_id);
 *  - at most one automatic split per pay cycle (partial UNIQUE index);
 *  - funds available = min(receipt amount, salary balance), so money already
 *    allocated or held for pending transfers can never be allocated again;
 *  - wallet allocations post immediately; beneficiary transfers place a hold
 *    and are sent by the worker after commit (transactional outbox).
 */
export async function executeSplit(ctx: Ctx, input: { receiptId: string; trigger: Trigger; actor?: Actor }): Promise<{ executionId: string | null; outcome: string }> {
  return ctx.db.tx(async (q) => {
    const { rows: rec } = await q.query<any>('SELECT * FROM salary_receipts WHERE id = $1', [input.receiptId]);
    const receipt = rec[0];
    if (!receipt) throw notFound('Salary payment');
    const { rows: users } = await q.query<any>('SELECT * FROM users WHERE id = $1 FOR UPDATE', [receipt.user_id]);
    const user = users[0];

    const existing = await q.query<{ id: string }>('SELECT id FROM split_executions WHERE salary_receipt_id = $1', [receipt.id]);
    if (existing.rows[0]) return { executionId: existing.rows[0].id, outcome: 'already_split' };

    const { rows: accts } = await q.query<any>('SELECT * FROM salary_accounts WHERE id = $1', [receipt.salary_account_id]);
    const account = accts[0];

    if (user.kyc_status !== 'approved' || account.status !== 'active') {
      await q.query(`UPDATE salary_receipts SET split_status = 'awaiting_eligibility', split_note = $2 WHERE id = $1`, [receipt.id, 'Identity verification is required before salary can be split.']);
      await notify(q, {
        userId: user.id,
        type: 'split_blocked',
        severity: 'warning',
        title: 'Salary not split yet',
        body: 'We received your salary but cannot split it until your identity verification is approved.',
        link: '/onboarding',
        dedupeKey: `split-blocked-kyc:${receipt.id}`,
        email: { subject: 'Action needed: verify your identity to split your salary' },
      });
      return { executionId: null, outcome: 'awaiting_eligibility' };
    }

    if (input.trigger === 'automatic') {
      const already = await q.query('SELECT 1 FROM split_executions WHERE user_id = $1 AND pay_cycle = $2 AND trigger = $3', [user.id, receipt.pay_cycle, 'automatic']);
      if (already.rows[0]) {
        await q.query(`UPDATE salary_receipts SET split_status = 'not_auto_split', split_note = $2 WHERE id = $1`, [
          receipt.id,
          `Your automatic split for ${cycleName(receipt.pay_cycle)} already ran. Use Run Now to split this payment.`,
        ]);
        await notify(q, {
          userId: user.id,
          type: 'split_skipped',
          title: 'Another payment received this cycle',
          body: `${formatMinor(receipt.amount)} arrived after this month's automatic split. It stays in your salary account; use Run Now if you want to split it too.`,
          link: '/splits',
          dedupeKey: `split-second-credit:${receipt.id}`,
        });
        return { executionId: null, outcome: 'cycle_already_split' };
      }
    }

    const rules = await activeRules(q, user.id);
    if (!rules.length) {
      await q.query(`UPDATE salary_receipts SET split_status = 'unsplit', split_note = $2 WHERE id = $1`, [receipt.id, 'No active split rules when this payment arrived.']);
      await notify(q, {
        userId: user.id,
        type: 'split_skipped',
        severity: 'warning',
        title: 'No active split rules',
        body: 'Your salary arrived but you have no active split rules, so it stayed in your salary account.',
        link: '/rules',
        dedupeKey: `split-no-rules:${receipt.id}`,
      });
      return { executionId: null, outcome: 'no_active_rules' };
    }

    const balance = await balanceOf(q, account.ledger_account_id);
    const available = Math.max(0, Math.min(receipt.amount, balance));
    const plan = planAllocation(receipt.amount, available, rules.map(toRuleInput), await transferLimits(q, user.id, ctx.now()));

    const execRef = reference('SPL');
    const { rows: ex } = await q.query<{ id: string }>(
      `INSERT INTO split_executions (reference, user_id, salary_receipt_id, trigger, pay_cycle, base_amount, available_amount, status, initiated_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',$8) RETURNING id`,
      [execRef, user.id, receipt.id, input.trigger, receipt.pay_cycle, receipt.amount, available, input.actor?.id ?? null],
    );
    const executionId = ex[0].id;
    const inFlight = await accountId(q, SYS.inFlight);

    for (const a of plan.allocations) {
      const r = rules.find((x) => x.id === a.ruleId)!;
      let status: 'success' | 'pending' | 'skipped' = 'skipped';
      let txId: string | null = null;
      if (a.outcome === 'allocate') {
        const isWallet = r.destination_type === 'wallet';
        const { rows: t } = await q.query<{ id: string }>(
          `INSERT INTO transactions (reference, user_id, type, status, amount, description, source_label, destination_label, wallet_id, beneficiary_id, rule_id, execution_id, salary_receipt_id, provider, completed_at)
           VALUES ($1,$2,$3,$4,$5,$6,'Salary account',$7,$8,$9,$10,$11,$12,$13, CASE WHEN $4 = 'success' THEN now() END) RETURNING id`,
          [
            reference(isWallet ? 'ALC' : 'TRF'),
            user.id,
            isWallet ? 'wallet_allocation' : 'beneficiary_transfer',
            isWallet ? 'success' : 'pending',
            a.allocated,
            `${r.name}: ${isWallet ? 'allocation to' : 'transfer to'} ${r.destination_name}`,
            r.destination_name,
            r.wallet_id,
            r.beneficiary_id,
            r.id,
            executionId,
            receipt.id,
            isWallet ? null : ctx.payments.name,
          ],
        );
        txId = t[0].id;
        if (isWallet) {
          await move(q, txId, 'wallet_allocation', `${r.name} → ${r.destination_name}`, account.ledger_account_id, r.wallet_ledger_id, a.allocated);
          status = 'success';
        } else {
          // Hold the funds now; the worker sends the transfer after commit.
          await move(q, txId, 'transfer_hold', `${r.name} → ${r.destination_name} (held)`, account.ledger_account_id, inFlight, a.allocated);
          await enqueue(q, 'process_transfer', { transactionId: txId }, { dedupeKey: `transfer:${txId}` });
          status = 'pending';
        }
      }
      await q.query(
        `INSERT INTO split_allocations (execution_id, seq, rule_id, rule_name, method, fixed_amount, percent_bp, priority, destination_type, destination_id, destination_name, requested_amount, allocated_amount, available_before, status, skip_reason, transaction_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
        [
          executionId,
          a.seq,
          r.id,
          r.name,
          r.method,
          r.fixed_amount,
          r.percent_bp,
          r.priority,
          r.destination_type,
          r.wallet_id ?? r.beneficiary_id,
          r.destination_name,
          a.requested,
          a.allocated,
          a.availableBefore,
          status,
          a.skipReason ?? null,
          txId,
        ],
      );
    }

    await q.query(`UPDATE salary_receipts SET split_status = 'split', split_note = NULL WHERE id = $1`, [receipt.id]);
    await audit(q, input.actor ?? SYSTEM, 'split.executed', { type: 'split_execution', id: executionId }, {
      trigger: input.trigger,
      base: receipt.amount,
      available,
      allocated: plan.totalAllocated,
      skipped: plan.allocations.filter((x) => x.outcome === 'skip').length,
    });
    await refreshExecutionStatus(q, executionId);
    return { executionId, outcome: 'executed' };
  });
}

/**
 * Derives an execution's status from its allocations (PRD FR-19) and sends
 * the summary notification once the execution is final.
 */
export async function refreshExecutionStatus(q: Queryable, executionId: string): Promise<ExecutionStatus> {
  const { rows } = await q.query<{ status: string }>('SELECT status FROM split_allocations WHERE execution_id = $1', [executionId]);
  const count = (s: string) => rows.filter((r) => r.status === s).length;
  const status: ExecutionStatus = count('pending') > 0 ? 'pending' : count('success') === 0 ? 'failed' : count('success') === rows.length ? 'successful' : 'partially_completed';
  const { rows: upd } = await q.query<any>(
    `UPDATE split_executions SET status = $2, completed_at = CASE WHEN $2 <> 'pending' THEN COALESCE(completed_at, now()) END
      WHERE id = $1 AND status IS DISTINCT FROM $2 RETURNING *`,
    [executionId, status],
  );
  const ex = upd[0];
  if (ex && status !== 'pending') {
    const totals = await q.query<{ ok: number; skipped: number; limited: number; failed: number }>(
      `SELECT COALESCE(SUM(allocated_amount) FILTER (WHERE status='success'),0)::bigint AS ok,
              COUNT(*) FILTER (WHERE status='skipped' AND skip_reason IS DISTINCT FROM 'limit_exceeded')::int AS skipped, COUNT(*) FILTER (WHERE skip_reason = 'limit_exceeded')::int AS limited, COUNT(*) FILTER (WHERE status='failed')::int AS failed
         FROM split_allocations WHERE execution_id = $1`,
      [executionId],
    );
    const t = totals.rows[0];
    const title = status === 'successful' ? 'Salary split completed' : status === 'partially_completed' ? 'Salary split partially completed' : 'Salary split failed';
    const extra = [t.skipped ? `${t.skipped} rule(s) skipped for insufficient funds` : '', t.limited ? `${t.limited} transfer(s) skipped: over your transfer limit` : '', t.failed ? `${t.failed} transfer(s) failed` : ''].filter(Boolean).join(', ');
    await notify(q, {
      userId: ex.user_id,
      type: 'split_executed',
      severity: status === 'successful' ? 'success' : status === 'failed' ? 'error' : 'warning',
      title,
      body: `${formatMinor(t.ok)} of ${formatMinor(ex.base_amount)} was distributed by your rules${extra ? ` (${extra})` : ''}. Anything left stays in your salary account.`,
      link: `/splits/${executionId}`,
      dedupeKey: `split-final:${executionId}`,
      email: { subject: title, pref: status === 'successful' ? 'email_split_summary' : undefined },
    });
  }
  return status;
}

/** Salary payments that can still be split with Run Now, oldest first. */
async function splittableReceipt(q: Queryable, userId: string) {
  const { rows } = await q.query<any>(
    `SELECT r.* FROM salary_receipts r WHERE r.user_id = $1 AND r.split_status IN ${SPLITTABLE}
       AND NOT EXISTS (SELECT 1 FROM split_executions e WHERE e.salary_receipt_id = r.id)
     ORDER BY r.received_at LIMIT 1`,
    [userId],
  );
  return rows[0] ?? null;
}

/** Run Now review: what would be allocated, without moving anything. */
export async function runNowPreview(ctx: Ctx, userId: string) {
  const receipt = await splittableReceipt(ctx.db, userId);
  const user = (await ctx.db.query<any>('SELECT kyc_status FROM users WHERE id = $1', [userId])).rows[0];
  const acct = (await ctx.db.query<any>('SELECT * FROM salary_accounts WHERE user_id = $1', [userId])).rows[0];
  if (!receipt || !acct) return { eligible: false, reason: 'There is no unsplit salary payment to split.', receipt: null, plan: null };
  if (user.kyc_status !== 'approved') return { eligible: false, reason: 'Complete identity verification first.', receipt: null, plan: null };
  const rules = await activeRules(ctx.db, userId);
  if (!rules.length) return { eligible: false, reason: 'Activate at least one split rule first.', receipt: null, plan: null };
  const balance = await balanceOf(ctx.db, acct.ledger_account_id);
  const available = Math.max(0, Math.min(receipt.amount, balance));
  const plan = planAllocation(receipt.amount, available, rules.map(toRuleInput), await transferLimits(ctx.db, userId, ctx.now()));
  return {
    eligible: available > 0,
    reason: available > 0 ? null : 'Your salary account has no available funds from this payment.',
    receipt: { id: receipt.id, amount: receipt.amount, receivedAt: receipt.received_at, payCycle: receipt.pay_cycle, note: receipt.split_note },
    plan: {
      base: plan.base,
      available: plan.available,
      totalAllocated: plan.totalAllocated,
      remaining: plan.remaining,
      allocations: plan.allocations.map((a) => {
        const r = rules.find((x) => x.id === a.ruleId)!;
        return { ruleId: r.id, ruleName: r.name, destinationName: r.destination_name, destinationType: r.destination_type, priority: r.priority, requested: a.requested, allocated: a.allocated, outcome: a.outcome, skipReason: a.skipReason ?? null };
      }),
    },
  };
}

export async function runNow(ctx: Ctx, actor: Actor & { id: string }, receiptId: string) {
  const { rows } = await ctx.db.query<any>('SELECT r.*, u.kyc_status FROM salary_receipts r JOIN users u ON u.id = r.user_id WHERE r.id = $1 AND r.user_id = $2', [receiptId, actor.id]);
  if (!rows[0]) throw notFound('Salary payment');
  if (rows[0].kyc_status !== 'approved') throw kycRequired();
  const res = await executeSplit(ctx, { receiptId, trigger: 'manual', actor });
  if (res.outcome === 'already_split') throw new AppError(409, 'already_split', 'This salary payment has already been split.', { executionId: res.executionId });
  if (!res.executionId) throw new AppError(422, res.outcome, 'This payment could not be split right now.');
  return { executionId: res.executionId };
}

// ------------------------------------------------------------------ queries

export async function listExecutions(ctx: Ctx, userId: string, page: number, pageSize: number) {
  const { rows } = await ctx.db.query<any>(
    `SELECT e.*,
            COALESCE(SUM(a.allocated_amount) FILTER (WHERE a.status='success' AND a.destination_type='wallet'),0)::bigint AS to_wallets,
            COALESCE(SUM(a.allocated_amount) FILTER (WHERE a.status='success' AND a.destination_type='beneficiary'),0)::bigint AS to_beneficiaries,
            COALESCE(SUM(a.allocated_amount) FILTER (WHERE a.status='pending'),0)::bigint AS pending,
            COUNT(*) OVER()::int AS total
       FROM split_executions e LEFT JOIN split_allocations a ON a.execution_id = e.id
      WHERE e.user_id = $1 GROUP BY e.id ORDER BY e.created_at DESC LIMIT $2 OFFSET $3`,
    [userId, pageSize, (page - 1) * pageSize],
  );
  return {
    total: rows[0]?.total ?? 0,
    items: rows.map((e) => ({
      id: e.id,
      reference: e.reference,
      trigger: e.trigger,
      payCycle: e.pay_cycle,
      salaryAmount: e.base_amount,
      available: e.available_amount,
      toWallets: e.to_wallets,
      toBeneficiaries: e.to_beneficiaries,
      pending: e.pending,
      remaining: e.available_amount - e.to_wallets - e.to_beneficiaries - e.pending,
      status: e.status,
      createdAt: e.created_at,
    })),
  };
}

export async function getExecution(ctx: Ctx, userId: string | null, id: string) {
  const { rows } = await ctx.db.query<any>(`SELECT * FROM split_executions WHERE id = $1 AND ($2::uuid IS NULL OR user_id = $2)`, [id, userId]);
  const e = rows[0];
  if (!e) throw notFound('Split execution');
  const allocs = await ctx.db.query<any>(
    `SELECT a.*, t.reference AS transaction_reference, t.status AS transaction_status, t.failure_reason
       FROM split_allocations a LEFT JOIN transactions t ON t.id = a.transaction_id WHERE a.execution_id = $1 ORDER BY a.seq`,
    [id],
  );
  const sum = (pred: (a: any) => boolean) => allocs.rows.filter(pred).reduce((s, a) => s + a.allocated_amount, 0);
  const toWallets = sum((a) => a.status === 'success' && a.destination_type === 'wallet');
  const toBeneficiaries = sum((a) => a.status === 'success' && a.destination_type === 'beneficiary');
  const pending = sum((a) => a.status === 'pending');
  return {
    id: e.id,
    reference: e.reference,
    trigger: e.trigger,
    payCycle: e.pay_cycle,
    salaryAmount: e.base_amount,
    available: e.available_amount,
    status: e.status,
    createdAt: e.created_at,
    completedAt: e.completed_at,
    salaryReceiptId: e.salary_receipt_id,
    toWallets,
    toBeneficiaries,
    pending,
    remaining: e.available_amount - toWallets - toBeneficiaries - pending,
    allocations: allocs.rows.map((a) => ({
      id: a.id,
      seq: a.seq,
      ruleId: a.rule_id,
      ruleName: a.rule_name,
      method: a.method,
      fixedAmount: a.fixed_amount,
      percentBp: a.percent_bp,
      priority: a.priority,
      destinationType: a.destination_type,
      destinationId: a.destination_id,
      destinationName: a.destination_name,
      requested: a.requested_amount,
      allocated: a.allocated_amount,
      availableBefore: a.available_before,
      status: a.status,
      skipReason: a.skip_reason,
      transactionId: a.transaction_id,
      transactionReference: a.transaction_reference,
      transactionStatus: a.transaction_status,
      failureReason: a.failure_reason,
    })),
  };
}

/** '2026-12' -> 'December 2026' */
function cycleName(cycle: string): string {
  return new Intl.DateTimeFormat('en-NG', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${cycle}-01T00:00:00Z`));
}
