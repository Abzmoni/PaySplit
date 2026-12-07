import type { Ctx } from '../context.js';
import { payCycleOf } from '../domain/paycycle.js';
import { reference } from '../lib/crypto.js';
import { AppError, ProviderError, providerUnavailable } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { formatMinor } from '../lib/money.js';
import { config } from '../lib/config.js';
import { audit, SYSTEM, type Actor } from './audit.js';
import { enqueue } from './jobs.js';
import { accountId, move, SYS } from './ledger.js';
import { notify } from './notifications.js';

/**
 * Confirms a salary pay-in against the provider's record of truth and books
 * it, exactly once. Called from webhooks, from the checkout callback and from
 * the reconciliation sweep; all paths converge here and are idempotent on the
 * provider reference.
 */
export async function confirmPayIn(ctx: Ctx, providerReference: string): Promise<{ receiptId: string | null; status: string }> {
  let record;
  try {
    record = await ctx.payments.verifyPayIn(providerReference);
  } catch (err) {
    if (err instanceof ProviderError && !err.definitive) throw err; // retry later
    throw err;
  }
  if (record.status !== 'success') {
    if (record.status === 'failed') {
      await ctx.db.query(`UPDATE admin_payins SET status = 'failed', failure_reason = 'Payment failed at provider', updated_at = now() WHERE provider_reference = $1 AND status = 'initiated'`, [providerReference]);
    }
    return { receiptId: null, status: record.status };
  }
  if (record.currency !== 'NGN') {
    logger.error({ reference: providerReference, currency: record.currency }, 'pay-in in unsupported currency ignored');
    return { receiptId: null, status: 'unsupported_currency' };
  }

  return ctx.db.tx(async (q) => {
    // Which salary account is this for? Admin test pay-ins carry it in metadata;
    // real virtual-account credits are matched on the receiving account.
    const meta = (record.metadata ?? {}) as Record<string, any>;
    const { rows: accts } = await q.query<any>(
      `SELECT sa.*, u.first_name, u.timezone FROM salary_accounts sa JOIN users u ON u.id = sa.user_id
        WHERE ($1::uuid IS NOT NULL AND sa.user_id = $1::uuid)
           OR ($2::text IS NOT NULL AND sa.account_number = $2)
           OR ($3::text IS NOT NULL AND sa.provider_customer_code = $3)
        LIMIT 1`,
      [meta.purpose === 'salary_payin' ? meta.user_id : null, record.receiverAccountNumber ?? null, record.customerCode ?? null],
    );
    const acct = accts[0];
    if (!acct) {
      logger.warn({ reference: providerReference }, 'pay-in does not match any salary account');
      return { receiptId: null, status: 'unmatched' };
    }

    const receivedAt = record.paidAt ?? ctx.now();
    const source = meta.purpose === 'salary_payin' ? 'admin_test' : 'virtual_account';
    const ins = await q.query<{ id: string }>(
      `INSERT INTO salary_receipts (user_id, salary_account_id, amount, provider, provider_reference, source, initiated_by, payer_name, pay_cycle, received_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (provider, provider_reference) DO NOTHING RETURNING id`,
      [acct.user_id, acct.id, record.amount, ctx.payments.name, providerReference, source, meta.admin_id ?? null, record.payerName ?? null, payCycleOf(receivedAt, acct.timezone), receivedAt],
    );
    if (!ins.rows[0]) {
      const existing = await q.query<{ id: string }>('SELECT id FROM salary_receipts WHERE provider = $1 AND provider_reference = $2', [ctx.payments.name, providerReference]);
      return { receiptId: existing.rows[0].id, status: 'duplicate' }; // already booked: duplicate webhook or callback
    }
    const receiptId = ins.rows[0].id;

    const { rows: tx } = await q.query<{ id: string }>(
      `INSERT INTO transactions (reference, user_id, type, status, amount, description, source_label, destination_label, salary_receipt_id, provider, provider_reference, completed_at)
       VALUES ($1,$2,'salary_credit','success',$3,$4,$5,'Salary account',$6,$7,$8, now()) RETURNING id`,
      [reference('SAL'), acct.user_id, record.amount, source === 'admin_test' ? 'Salary received (sandbox test pay-in)' : 'Salary received', record.payerName ?? 'Employer', receiptId, ctx.payments.name, providerReference],
    );
    await move(q, tx[0].id, 'salary_credit', `Salary received ${providerReference}`, await accountId(q, SYS.clearing), acct.ledger_account_id, record.amount);

    await q.query(`UPDATE admin_payins SET status = 'confirmed', salary_receipt_id = $2, updated_at = now() WHERE provider_reference = $1`, [providerReference, receiptId]);
    await notify(q, {
      userId: acct.user_id,
      type: 'salary_received',
      severity: 'success',
      title: 'Salary received',
      body: `${formatMinor(record.amount)} landed in your PaySplit salary account. Your split rules will run now.`,
      link: '/transactions',
      dedupeKey: `salary-received:${receiptId}`,
      email: { subject: `Salary received: ${formatMinor(record.amount)}`, pref: 'email_salary_received' },
    });
    await audit(q, SYSTEM, 'salary.received', { type: 'salary_receipt', id: receiptId }, { amount: record.amount, source });
    // The split runs in the worker, after this commit. An admin test pay-in is an explicit
    // request to exercise the rules, so it always splits ('admin' trigger) and does not use
    // up the user's once-per-cycle automatic split.
    await enqueue(q, 'execute_split', { receiptId, trigger: source === 'admin_test' ? 'admin' : 'automatic' }, { dedupeKey: `split:${receiptId}` });
    return { receiptId, status: 'confirmed' };
  });
}

/** Admin: start a sandbox salary pay-in to an eligible user's salary account. */
export async function initiateAdminPayIn(ctx: Ctx, admin: Actor & { id: string }, userId: string, amount: number) {
  const { rows } = await ctx.db.query<any>(
    `SELECT u.id, u.email, u.kyc_status, sa.status AS account_status FROM users u LEFT JOIN salary_accounts sa ON sa.user_id = u.id WHERE u.id = $1 AND u.role = 'user'`,
    [userId],
  );
  const u = rows[0];
  if (!u) throw new AppError(404, 'not_found', 'User not found.');
  if (u.kyc_status !== 'approved' || u.account_status !== 'active') {
    throw new AppError(422, 'not_eligible', 'Only verified users with an active salary account can receive a test pay-in.');
  }
  const ref = reference('PAYIN');
  await ctx.db.query(`INSERT INTO admin_payins (admin_id, user_id, amount, provider, provider_reference, status) VALUES ($1,$2,$3,$4,$5,'initiated')`, [
    admin.id,
    userId,
    amount,
    ctx.payments.name,
    ref,
  ]);
  await audit(ctx.db, admin, 'admin.payin_initiated', { type: 'user', id: userId }, { amount, reference: ref });
  try {
    const r = await ctx.payments.initiatePayIn({
      reference: ref,
      amount,
      email: u.email,
      metadata: { purpose: 'salary_payin', user_id: userId, admin_id: admin.id },
      callbackUrl: `${config.APP_URL}/admin/payins/${ref}`,
    });
    if (r.checkoutUrl) await ctx.db.query('UPDATE admin_payins SET checkout_url = $2 WHERE provider_reference = $1', [ref, r.checkoutUrl]);
    return { reference: ref, checkoutUrl: r.checkoutUrl ?? null };
  } catch (err) {
    await ctx.db.query(`UPDATE admin_payins SET status = 'failed', failure_reason = $2, updated_at = now() WHERE provider_reference = $1`, [ref, (err as Error).message.slice(0, 200)]);
    if (err instanceof ProviderError && err.definitive) throw new AppError(422, 'payin_rejected', `The payment provider rejected the pay-in: ${err.message}`);
    throw providerUnavailable();
  }
}
