import type { Ctx } from '../context.js';
import { logger } from '../lib/logger.js';
import { accountId, balanceOf, SYS, trialBalance } from './ledger.js';
import { applyTransferOutcome } from './transfers.js';

interface Check {
  name: string;
  ok: boolean;
  detail: string;
  items?: unknown[];
}

/**
 * Reconciliation: internal consistency of the ledger, plus our records
 * against the payment provider's record of truth. Mismatches are recorded
 * (and shown in the admin console); safe corrections are applied through
 * the normal idempotent outcome path.
 */
export async function runReconciliation(ctx: Ctx): Promise<{ id: string; mismatches: number; checks: Check[] }> {
  const checks: Check[] = [];

  const tb = await trialBalance(ctx.db);
  checks.push({ name: 'Trial balance', ok: tb.debits === tb.credits, detail: `debits ${tb.debits} / credits ${tb.credits}` });

  const unbalanced = await ctx.db.query<any>(
    `SELECT je.id FROM journal_entries je JOIN journal_lines jl ON jl.entry_id = je.id GROUP BY je.id
     HAVING SUM(CASE WHEN jl.direction='debit' THEN jl.amount ELSE -jl.amount END) <> 0`,
  );
  checks.push({ name: 'Balanced entries', ok: unbalanced.rows.length === 0, detail: `${unbalanced.rows.length} unbalanced entries`, items: unbalanced.rows });

  const negative = await ctx.db.query<any>(
    `SELECT a.code, SUM(CASE WHEN l.direction='credit' THEN l.amount ELSE -l.amount END)::bigint AS bal
       FROM ledger_accounts a JOIN journal_lines l ON l.account_id = a.id WHERE a.kind IN ('salary','wallet')
      GROUP BY a.code HAVING SUM(CASE WHEN l.direction='credit' THEN l.amount ELSE -l.amount END) < 0`,
  );
  checks.push({ name: 'No negative user balances', ok: negative.rows.length === 0, detail: `${negative.rows.length} accounts below zero`, items: negative.rows });

  // Each transaction's journal must match its status.
  const mismatched = await ctx.db.query<any>(
    `SELECT t.reference, t.type, t.status, array_agg(je.kind ORDER BY je.created_at) AS kinds
       FROM transactions t LEFT JOIN journal_entries je ON je.transaction_id = t.id
      GROUP BY t.id HAVING NOT (
        (t.type IN ('salary_credit') AND array_agg(je.kind) = ARRAY['salary_credit'])
     OR (t.type = 'wallet_allocation' AND array_agg(je.kind) = ARRAY['wallet_allocation'])
     OR (t.type = 'wallet_to_salary' AND array_agg(je.kind) = ARRAY['wallet_to_salary'])
     OR (t.type = 'beneficiary_transfer' AND t.status IN ('pending','retrying') AND array_agg(je.kind ORDER BY je.created_at) = ARRAY['transfer_hold'])
     OR (t.type = 'beneficiary_transfer' AND t.status = 'success' AND (array_agg(je.kind ORDER BY je.created_at) = ARRAY['transfer_hold','transfer_settle'] OR array_agg(je.kind ORDER BY je.created_at) = ARRAY['transfer_hold','transfer_release','transfer_late_success']))
     OR (t.type = 'beneficiary_transfer' AND t.status = 'failed' AND array_agg(je.kind ORDER BY je.created_at) = ARRAY['transfer_hold','transfer_release'])
     OR (t.type = 'beneficiary_transfer' AND t.status = 'reversed' AND array_agg(je.kind ORDER BY je.created_at) = ARRAY['transfer_hold','transfer_settle','transfer_reversal']))`,
  );
  checks.push({ name: 'Transactions match ledger', ok: mismatched.rows.length === 0, detail: `${mismatched.rows.length} transactions whose ledger entries do not match their status`, items: mismatched.rows });

  // In-flight account must equal the sum of pending transfers.
  const inFlight = await balanceOf(ctx.db, await accountId(ctx.db, SYS.inFlight));
  const pendingSum = await ctx.db.query<{ s: number }>(`SELECT COALESCE(SUM(amount),0)::bigint AS s FROM transactions WHERE type='beneficiary_transfer' AND status IN ('pending','retrying')`);
  checks.push({ name: 'In-flight equals pending transfers', ok: inFlight === pendingSum.rows[0].s, detail: `ledger ${inFlight} / transactions ${pendingSum.rows[0].s}` });

  // Provider truth for transfers that have been non-final for a while.
  const stale = await ctx.db.query<any>(`SELECT * FROM transactions WHERE type='beneficiary_transfer' AND status IN ('pending','retrying') AND updated_at < now() - interval '5 minutes' LIMIT 50`);
  const providerMismatches: unknown[] = [];
  for (const t of stale.rows) {
    try {
      const v = await ctx.payments.verifyTransfer(t.reference);
      if (v.status !== 'pending' && v.status !== 'not_found') {
        providerMismatches.push({ reference: t.reference, ours: t.status, provider: v.status });
        await applyTransferOutcome(ctx, t.reference, v.status, v.failureReason, 'reconcile');
      }
    } catch (err) {
      logger.warn({ err: (err as Error).message, reference: t.reference }, 'reconcile verify failed');
    }
  }
  checks.push({
    name: 'Transfers vs provider',
    ok: providerMismatches.length === 0,
    detail: `${stale.rows.length} stale transfers checked, ${providerMismatches.length} corrected from provider status`,
    items: providerMismatches,
  });

  // Salary receipts we booked must be successful at the provider (sampled, most recent).
  const recent = await ctx.db.query<any>(`SELECT provider_reference, amount FROM salary_receipts WHERE provider = $1 ORDER BY confirmed_at DESC LIMIT 20`, [ctx.payments.name]);
  const payinMismatches: unknown[] = [];
  let unverifiable = 0;
  for (const r of recent.rows) {
    try {
      const v = await ctx.payments.verifyPayIn(r.provider_reference);
      // The local simulator keeps its records in memory, so payments from before a restart
      // can't be looked up. That's not a mismatch; a real provider always has the record.
      if (ctx.payments.simulated && v.status === 'not_found') {
        unverifiable++;
        continue;
      }
      if (v.status !== 'success' || v.amount !== r.amount) payinMismatches.push({ reference: r.provider_reference, ours: r.amount, provider: { status: v.status, amount: v.amount } });
    } catch (err) {
      logger.warn({ err: (err as Error).message }, 'reconcile pay-in verify failed');
    }
  }
  checks.push({ name: 'Salary receipts vs provider', ok: payinMismatches.length === 0, detail: `${recent.rows.length - unverifiable} receipts checked, ${payinMismatches.length} mismatched${unverifiable ? ` (${unverifiable} from before a simulator restart skipped)` : ''}`, items: payinMismatches });

  // Pay-ins confirmed at the provider but never booked (e.g. a missed webhook).
  const initiated = await ctx.db.query<any>(`SELECT provider_reference FROM admin_payins WHERE status = 'initiated' AND created_at < now() - interval '2 minutes' LIMIT 20`);
  const { confirmPayIn } = await import('./payins.js');
  let recovered = 0;
  for (const p of initiated.rows) {
    try {
      const r = await confirmPayIn(ctx, p.provider_reference);
      if (r.status === 'confirmed') recovered++;
    } catch {
      /* provider unavailable; next run */
    }
  }
  checks.push({ name: 'Missed pay-in webhooks', ok: true, detail: `${initiated.rows.length} unconfirmed pay-ins checked, ${recovered} recovered` });

  const mismatches = checks.filter((c) => !c.ok).length;
  const { rows } = await ctx.db.query<{ id: string }>('INSERT INTO reconciliation_runs (finished_at, checks, mismatches) VALUES (now(), $1, $2) RETURNING id', [
    JSON.stringify(checks),
    mismatches,
  ]);
  if (mismatches) logger.error({ mismatches, checks: checks.filter((c) => !c.ok).map((c) => c.name) }, 'reconciliation found mismatches');
  return { id: rows[0].id, mismatches, checks };
}
