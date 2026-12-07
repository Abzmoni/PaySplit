import type { Ctx } from '../context.js';
import type { Queryable } from '../db/db.js';
import { ProviderError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { formatMinor } from '../lib/money.js';
import { audit, SYSTEM } from './audit.js';
import { enqueue } from './jobs.js';
import { accountId, move, SYS } from './ledger.js';
import { notify } from './notifications.js';
import { refreshExecutionStatus } from './splits.js';

/**
 * Beneficiary transfer lifecycle.
 *
 *   pending ──send──▶ success
 *      │  ╲            │
 *      │   ╲unknown    ╰──reversed──▶ reversed
 *      │    ▼
 *      │  retrying ──verify first, then resend with the SAME reference──▶ ...
 *      ▼
 *    failed   (only on a definitive provider answer; the hold is released)
 *
 * Safety rules:
 *  - The transaction reference is the provider idempotency key. A retry
 *    reuses it, so the provider itself refuses a second payout.
 *  - Before any retry we ask the provider what happened (verify) and only
 *    resend if it has no record of the transfer.
 *  - Funds are released only on a definitive failure, never on a timeout.
 *  - Final states never regress; duplicate or out-of-order events are no-ops.
 */

const FINAL = new Set(['success', 'failed', 'reversed']);

/** Worker handler for process_transfer jobs. Throws to request a retry. */
export async function processTransfer(ctx: Ctx, transactionId: string): Promise<void> {
  const { rows } = await ctx.db.query<any>(
    `UPDATE transactions SET attempts = attempts + 1, updated_at = now() WHERE id = $1 AND status IN ('pending','retrying') RETURNING *`,
    [transactionId],
  );
  const tx = rows[0];
  if (!tx) return; // already final

  // Anything after the first attempt may already have reached the provider.
  if (tx.attempts > 1 || tx.provider_status) {
    const known = await ctx.payments.verifyTransfer(tx.reference).catch((err) => {
      throw new ProviderError(`verify before retry failed: ${(err as Error).message}`, false);
    });
    if (known.status !== 'not_found') {
      await applyTransferOutcome(ctx, tx.reference, known.status, known.failureReason, 'verify');
      if (known.status === 'pending') await scheduleReconcile(ctx.db, tx.id, 5);
      return;
    }
  }

  const { rows: b } = await ctx.db.query<any>('SELECT * FROM beneficiaries WHERE id = $1', [tx.beneficiary_id]);
  const beneficiary = b[0];
  try {
    const res = await ctx.payments.transfer({
      reference: tx.reference,
      amount: tx.amount,
      recipientCode: beneficiary.provider_recipient_code,
      reason: beneficiary.narration || `PaySplit: ${tx.description}`.slice(0, 100),
    });
    await ctx.db.query('UPDATE transactions SET provider_reference = COALESCE($2, provider_reference), provider_status = $3 WHERE id = $1', [tx.id, res.providerReference ?? null, res.status]);
    await applyTransferOutcome(ctx, tx.reference, res.status, res.failureReason, 'initiate');
    if (res.status === 'pending') await scheduleReconcile(ctx.db, tx.id, 3);
  } catch (err) {
    if (err instanceof ProviderError && err.definitive) {
      if (err.providerCode === 'duplicate_reference') {
        // The provider already has this transfer: never resend, reconcile instead.
        await scheduleReconcile(ctx.db, tx.id, 0);
        return;
      }
      await applyTransferOutcome(ctx, tx.reference, 'failed', err.message, 'initiate');
      return;
    }
    // Outcome unknown (timeout, 5xx). Mark retrying and let the queue retry with backoff.
    await ctx.db.query(`UPDATE transactions SET status = 'retrying', provider_status = 'unknown', updated_at = now() WHERE id = $1 AND status IN ('pending','retrying')`, [tx.id]);
    await notify(ctx.db, {
      userId: tx.user_id,
      type: 'transfer_retrying',
      severity: 'warning',
      title: 'Transfer delayed',
      body: `Your ${formatMinor(tx.amount)} transfer to ${tx.destination_label} is taking longer than usual. We are confirming its status with the bank before retrying; you will not be charged twice.`,
      link: `/transactions/${tx.id}`,
      dedupeKey: `transfer-retrying:${tx.id}`,
      email: { subject: 'Your PaySplit transfer is delayed' },
    });
    throw err;
  }
}

async function scheduleReconcile(q: Queryable, transactionId: string, minutes: number) {
  await enqueue(q, 'reconcile_transfer', { transactionId }, { runAt: new Date(Date.now() + minutes * 60_000), dedupeKey: `reconcile:${transactionId}:${Math.floor(Date.now() / 60_000)}` });
}

/** Worker handler: ask the provider for the truth about a non-final transfer. */
export async function reconcileTransfer(ctx: Ctx, transactionId: string): Promise<void> {
  const { rows } = await ctx.db.query<any>('SELECT * FROM transactions WHERE id = $1', [transactionId]);
  const tx = rows[0];
  if (!tx || FINAL.has(tx.status)) return;
  const known = await ctx.payments.verifyTransfer(tx.reference);
  if (known.status === 'not_found') {
    // Never reached the provider: safe to (re)send with the same reference.
    await enqueue(ctx.db, 'process_transfer', { transactionId }, { dedupeKey: `transfer:${transactionId}:resend:${tx.attempts}` });
    return;
  }
  await applyTransferOutcome(ctx, tx.reference, known.status, known.failureReason, 'reconcile');
  if (known.status === 'pending') await scheduleReconcile(ctx.db, tx.id, 10);
}

/**
 * Apply a provider outcome to a transfer exactly once, with ledger entries.
 * Safe to call repeatedly and in any order (webhook, verify, reconciliation).
 */
export async function applyTransferOutcome(
  ctx: Ctx,
  ref: string,
  outcome: 'success' | 'pending' | 'failed' | 'reversed',
  reason: string | undefined,
  via: 'webhook' | 'initiate' | 'verify' | 'reconcile',
): Promise<void> {
  if (outcome === 'pending') return;
  await ctx.db.tx(async (q) => {
    const { rows } = await q.query<any>(`SELECT * FROM transactions WHERE reference = $1 AND type = 'beneficiary_transfer' FOR UPDATE`, [ref]);
    const tx = rows[0];
    if (!tx) {
      logger.warn({ reference: ref, via }, 'transfer outcome for unknown reference');
      return;
    }
    const from = tx.status as string;
    if (from === outcome) return; // duplicate event

    const salary = (await q.query<any>('SELECT ledger_account_id FROM salary_accounts WHERE user_id = $1', [tx.user_id])).rows[0].ledger_account_id;
    const inFlight = await accountId(q, SYS.inFlight);
    const clearing = await accountId(q, SYS.clearing);
    let next: string | null = null;

    if ((from === 'pending' || from === 'retrying') && outcome === 'success') {
      await move(q, tx.id, 'transfer_settle', `Transfer ${ref} settled`, inFlight, clearing, tx.amount);
      next = 'success';
    } else if ((from === 'pending' || from === 'retrying') && outcome === 'failed') {
      await move(q, tx.id, 'transfer_release', `Transfer ${ref} failed: hold released`, inFlight, salary, tx.amount);
      next = 'failed';
    } else if (from === 'success' && (outcome === 'reversed' || outcome === 'failed')) {
      // Money went out and came back to our provider balance: return it to the user.
      await move(q, tx.id, 'transfer_reversal', `Transfer ${ref} reversed`, clearing, salary, tx.amount);
      next = 'reversed';
    } else if (from === 'failed' && outcome === 'success') {
      // Late success after we had released the hold: the money did leave. Book it
      // and flag it for review rather than pretending it failed.
      await move(q, tx.id, 'transfer_late_success', `Transfer ${ref} late success correction`, salary, clearing, tx.amount);
      next = 'success';
      await audit(q, SYSTEM, 'transfer.late_success_corrected', { type: 'transaction', id: tx.id }, { via });
    } else {
      logger.info({ reference: ref, from, outcome, via }, 'ignored transfer transition');
      return;
    }

    await q.query(
      `UPDATE transactions SET status = $2, provider_status = $3, failure_reason = $4, updated_at = now(), completed_at = CASE WHEN $2 IN ('success','failed','reversed') THEN now() END WHERE id = $1`,
      [tx.id, next, outcome, next === 'success' ? null : (reason ?? 'Transfer failed at the beneficiary bank')],
    );
    const allocStatus = next === 'success' ? 'success' : 'failed';
    await q.query(`UPDATE split_allocations SET status = $2 WHERE transaction_id = $1`, [tx.id, allocStatus]);
    await audit(q, SYSTEM, `transfer.${next}`, { type: 'transaction', id: tx.id }, { via, amount: tx.amount });

    if (next === 'success') {
      await notify(q, {
        userId: tx.user_id,
        type: 'transfer_success',
        severity: 'success',
        title: 'Transfer sent',
        body: `${formatMinor(tx.amount)} was sent to ${tx.destination_label}. Reference ${tx.reference}.`,
        link: `/transactions/${tx.id}`,
        dedupeKey: `transfer-success:${tx.id}`,
        email: { subject: `Receipt: ${formatMinor(tx.amount)} sent to ${tx.destination_label}`, pref: 'email_receipts' },
      });
    } else {
      await notify(q, {
        userId: tx.user_id,
        type: 'transfer_failed',
        severity: 'error',
        title: next === 'reversed' ? 'Transfer reversed' : 'Transfer failed',
        body: `Your ${formatMinor(tx.amount)} transfer to ${tx.destination_label} ${next === 'reversed' ? 'was reversed by the bank' : 'did not go through'}. The money is back in your salary account.`,
        link: `/transactions/${tx.id}`,
        dedupeKey: `transfer-${next}:${tx.id}`,
        email: { subject: `PaySplit transfer ${next}: ${formatMinor(tx.amount)} to ${tx.destination_label}` },
      });
    }
    if (tx.execution_id) await refreshExecutionStatus(q, tx.execution_id);
  });
}
