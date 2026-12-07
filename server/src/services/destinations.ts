import type { Ctx } from '../context.js';
import type { Queryable } from '../db/db.js';
import { decrypt, encrypt, mask, reference } from '../lib/crypto.js';
import { AppError, ProviderError, badRequest, conflict, kycRequired, notFound, providerUnavailable } from '../lib/errors.js';
import { audit, type Actor } from './audit.js';
import { balanceOf, balancesOf, createAccount, move } from './ledger.js';
import { notify } from './notifications.js';

export const WALLET_CATEGORIES = ['savings', 'emergency', 'rent', 'bills', 'education', 'travel', 'investment', 'other'] as const;
export const BENEFICIARY_CATEGORIES = ['family', 'personal', 'rent', 'utilities', 'education', 'bills', 'other'] as const;

type UserActor = Actor & { id: string };

// ------------------------------------------------------------------ wallets

async function linkedRule(q: Queryable, column: 'wallet_id' | 'beneficiary_id', id: string) {
  const { rows } = await q.query<any>(`SELECT * FROM split_rules WHERE ${column} = $1 AND deleted_at IS NULL`, [id]);
  return rows[0] ?? null;
}

function walletDto(w: any, balance: number, rule: any) {
  return {
    id: w.id,
    name: w.name,
    category: w.category,
    description: w.description,
    targetAmount: w.target_amount,
    targetProgress: w.target_amount ? Math.min(1, balance / w.target_amount) : null,
    balance,
    currency: w.currency,
    archived: Boolean(w.archived_at),
    createdAt: w.created_at,
    rule: rule ? { id: rule.id, name: rule.name, status: rule.status, method: rule.method, fixedAmount: rule.fixed_amount, percentBp: rule.percent_bp, priority: rule.priority } : null,
  };
}

export async function listWallets(ctx: Ctx, userId: string) {
  const { rows } = await ctx.db.query<any>('SELECT * FROM wallets WHERE user_id = $1 AND archived_at IS NULL ORDER BY created_at', [userId]);
  const balances = await balancesOf(ctx.db, rows.map((w) => w.ledger_account_id));
  const rules = await ctx.db.query<any>('SELECT * FROM split_rules WHERE user_id = $1 AND wallet_id IS NOT NULL AND deleted_at IS NULL', [userId]);
  return rows.map((w) => walletDto(w, balances.get(w.ledger_account_id) ?? 0, rules.rows.find((r) => r.wallet_id === w.id)));
}

export async function ownedWallet(q: Queryable, userId: string, id: string) {
  const { rows } = await q.query<any>('SELECT * FROM wallets WHERE id = $1 AND user_id = $2', [id, userId]);
  if (!rows[0]) throw notFound('Wallet');
  return rows[0];
}

export async function getWallet(ctx: Ctx, userId: string, id: string) {
  const w = await ownedWallet(ctx.db, userId, id);
  const balance = await balanceOf(ctx.db, w.ledger_account_id);
  const totals = await ctx.db.query<{ allocated: number; moved: number }>(
    `SELECT COALESCE(SUM(amount) FILTER (WHERE type = 'wallet_allocation' AND status = 'success'),0)::bigint AS allocated,
            COALESCE(SUM(amount) FILTER (WHERE type = 'wallet_to_salary' AND status = 'success'),0)::bigint AS moved
       FROM transactions WHERE wallet_id = $1`,
    [id],
  );
  const activity = await ctx.db.query<any>(
    `SELECT id, reference, type, status, amount, description, created_at FROM transactions WHERE wallet_id = $1 ORDER BY created_at DESC LIMIT 10`,
    [id],
  );
  return {
    ...walletDto(w, balance, await linkedRule(ctx.db, 'wallet_id', id)),
    totalAllocated: totals.rows[0].allocated,
    totalMovedToSalary: totals.rows[0].moved,
    recentActivity: activity.rows.map(txSummary),
  };
}

export async function createWallet(ctx: Ctx, actor: UserActor, input: { name: string; category: string; targetAmount?: number | null; description?: string | null }) {
  return ctx.db.tx(async (q) => {
    const { rows } = await q.query<{ id: string }>('SELECT gen_random_uuid() AS id');
    const id = rows[0].id;
    const ledgerId = await createAccount(q, { code: `wallet:${id}`, userId: actor.id, kind: 'wallet' });
    await q.query('INSERT INTO wallets (id, user_id, ledger_account_id, name, category, target_amount, description) VALUES ($1,$2,$3,$4,$5,$6,$7)', [
      id,
      actor.id,
      ledgerId,
      input.name.trim(),
      input.category,
      input.targetAmount ?? null,
      input.description?.trim() || null,
    ]);
    await audit(q, actor, 'wallet.created', { type: 'wallet', id });
    return { id };
  });
}

export async function updateWallet(ctx: Ctx, actor: UserActor, id: string, input: { name?: string; category?: string; targetAmount?: number | null; description?: string | null }) {
  const w = await ownedWallet(ctx.db, actor.id, id);
  if (w.archived_at) throw badRequest('This wallet has been removed.');
  await ctx.db.query(
    `UPDATE wallets SET name = COALESCE($3, name), category = COALESCE($4, category),
            target_amount = CASE WHEN $5::boolean THEN $6::bigint ELSE target_amount END,
            description = CASE WHEN $7::boolean THEN $8 ELSE description END, updated_at = now()
      WHERE id = $1 AND user_id = $2`,
    [id, actor.id, input.name?.trim() ?? null, input.category ?? null, 'targetAmount' in input, input.targetAmount ?? null, 'description' in input, input.description?.trim() || null],
  );
  await audit(ctx.db, actor, 'wallet.updated', { type: 'wallet', id }, { fields: Object.keys(input) });
}

export async function archiveWallet(ctx: Ctx, actor: UserActor, id: string) {
  const w = await ownedWallet(ctx.db, actor.id, id);
  const balance = await balanceOf(ctx.db, w.ledger_account_id);
  if (balance > 0) throw conflict('Move the remaining balance to your salary account before removing this wallet.');
  if (await linkedRule(ctx.db, 'wallet_id', id)) throw conflict('Delete the split rule linked to this wallet first, so no salary is redirected silently.');
  await ctx.db.query('UPDATE wallets SET archived_at = now(), updated_at = now() WHERE id = $1', [id]);
  await audit(ctx.db, actor, 'wallet.archived', { type: 'wallet', id });
}

/** Internal movement: wallet → the user's own salary account. Instant; no provider involved. */
export async function moveToSalary(ctx: Ctx, actor: UserActor, walletId: string, amount: number) {
  return ctx.db.tx(async (q) => {
    const u = await q.query<{ kyc_status: string }>('SELECT kyc_status FROM users WHERE id = $1 FOR UPDATE', [actor.id]);
    if (u.rows[0].kyc_status !== 'approved') throw kycRequired();
    const w = await ownedWallet(q, actor.id, walletId);
    if (w.archived_at) throw badRequest('This wallet has been removed.');
    const sa = await q.query<any>(`SELECT * FROM salary_accounts WHERE user_id = $1 AND status = 'active'`, [actor.id]);
    if (!sa.rows[0]) throw new AppError(422, 'salary_account_required', 'Your salary account is not active yet.');
    const balance = await balanceOf(q, w.ledger_account_id);
    if (amount > balance) throw new AppError(422, 'insufficient_funds', 'The amount is more than this wallet’s available balance.', { available: balance });

    const ref = reference('MOV');
    const { rows } = await q.query<{ id: string }>(
      `INSERT INTO transactions (reference, user_id, type, status, amount, description, source_label, destination_label, wallet_id, completed_at)
       VALUES ($1,$2,'wallet_to_salary','success',$3,$4,$5,'Salary account',$6, now()) RETURNING id`,
      [ref, actor.id, amount, `Moved from ${w.name} to salary account`, w.name, walletId],
    );
    await move(q, rows[0].id, 'wallet_to_salary', `Wallet ${w.name} to salary account`, w.ledger_account_id, sa.rows[0].ledger_account_id, amount);
    await audit(q, actor, 'wallet.moved_to_salary', { type: 'transaction', id: rows[0].id }, { amount });
    return { transactionId: rows[0].id, reference: ref };
  });
}

// ------------------------------------------------------------ beneficiaries

function beneficiaryDto(b: any, rule: any) {
  return {
    id: b.id,
    name: b.name,
    category: b.category,
    bankCode: b.bank_code,
    bankName: b.bank_name,
    accountNumberMasked: mask(b.account_last4.padStart(10, '0')),
    accountName: b.account_name,
    accountNameVerified: b.account_name_verified,
    narration: b.narration,
    createdAt: b.created_at,
    archived: Boolean(b.archived_at),
    rule: rule ? { id: rule.id, name: rule.name, status: rule.status, method: rule.method, fixedAmount: rule.fixed_amount, percentBp: rule.percent_bp, priority: rule.priority } : null,
  };
}

export async function ownedBeneficiary(q: Queryable, userId: string, id: string) {
  const { rows } = await q.query<any>('SELECT * FROM beneficiaries WHERE id = $1 AND user_id = $2', [id, userId]);
  if (!rows[0]) throw notFound('Beneficiary');
  return rows[0];
}

export async function listBeneficiaries(ctx: Ctx, userId: string) {
  const { rows } = await ctx.db.query<any>('SELECT * FROM beneficiaries WHERE user_id = $1 AND archived_at IS NULL ORDER BY created_at', [userId]);
  const rules = await ctx.db.query<any>('SELECT * FROM split_rules WHERE user_id = $1 AND beneficiary_id IS NOT NULL AND deleted_at IS NULL', [userId]);
  return rows.map((b) => beneficiaryDto(b, rules.rows.find((r) => r.beneficiary_id === b.id)));
}

export async function getBeneficiary(ctx: Ctx, userId: string, id: string) {
  const b = await ownedBeneficiary(ctx.db, userId, id);
  const transfers = await ctx.db.query<any>(
    `SELECT id, reference, type, status, amount, description, created_at FROM transactions WHERE beneficiary_id = $1 ORDER BY created_at DESC LIMIT 10`,
    [id],
  );
  const totals = await ctx.db.query<{ sent: number }>(`SELECT COALESCE(SUM(amount) FILTER (WHERE status='success'),0)::bigint AS sent FROM transactions WHERE beneficiary_id = $1`, [id]);
  return { ...beneficiaryDto(b, await linkedRule(ctx.db, 'beneficiary_id', id)), totalSent: totals.rows[0].sent, recentTransfers: transfers.rows.map(txSummary) };
}

export async function listBanks(ctx: Ctx) {
  try {
    return await ctx.payments.listBanks();
  } catch {
    throw providerUnavailable('We could not load the bank list right now. Please try again shortly.');
  }
}

export async function resolveAccount(ctx: Ctx, accountNumber: string, bankCode: string) {
  if (!/^\d{10}$/.test(accountNumber)) throw badRequest('Account number must be 10 digits.');
  try {
    return await ctx.payments.resolveAccount(accountNumber, bankCode);
  } catch (err) {
    if (err instanceof ProviderError && err.definitive) {
      throw new AppError(422, 'account_unresolved', 'We could not verify that account. Check the bank and account number.');
    }
    throw providerUnavailable('Account lookup is temporarily unavailable. Please try again shortly.');
  }
}

export async function createBeneficiary(
  ctx: Ctx,
  actor: UserActor,
  input: { name: string; category: string; bankCode: string; accountNumber: string; narration?: string | null },
) {
  const banks = await listBanks(ctx);
  const bank = banks.find((b) => b.code === input.bankCode);
  if (!bank) throw badRequest('Select a supported bank.');
  const { accountName } = await resolveAccount(ctx, input.accountNumber, input.bankCode);
  let recipientCode: string;
  try {
    ({ recipientCode } = await ctx.payments.createRecipient({ name: accountName, accountNumber: input.accountNumber, bankCode: input.bankCode }));
  } catch (err) {
    if (err instanceof ProviderError && err.definitive) throw new AppError(422, 'recipient_rejected', 'Our payment partner could not accept this account for payouts.');
    throw providerUnavailable();
  }
  const { rows } = await ctx.db.query<{ id: string }>(
    `INSERT INTO beneficiaries (user_id, name, category, bank_code, bank_name, account_number_enc, account_last4, account_name, account_name_verified, narration, provider_recipient_code)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true,$9,$10) RETURNING id`,
    [actor.id, input.name.trim(), input.category, bank.code, bank.name, encrypt(input.accountNumber), input.accountNumber.slice(-4), accountName, input.narration?.trim() || null, recipientCode],
  );
  await audit(ctx.db, actor, 'beneficiary.created', { type: 'beneficiary', id: rows[0].id }, { bank: bank.code });
  return { id: rows[0].id, accountName };
}

export async function updateBeneficiary(
  ctx: Ctx,
  actor: UserActor,
  id: string,
  input: { name?: string; category?: string; narration?: string | null; bankCode?: string; accountNumber?: string },
) {
  const b = await ownedBeneficiary(ctx.db, actor.id, id);
  if (b.archived_at) throw badRequest('This beneficiary has been removed.');
  const bankChanged = (input.bankCode && input.bankCode !== b.bank_code) || (input.accountNumber && input.accountNumber !== decrypt(b.account_number_enc));
  if (bankChanged) {
    // Critical change: revalidate with the provider and issue a new recipient.
    const bankCode = input.bankCode ?? b.bank_code;
    const accountNumber = input.accountNumber ?? decrypt(b.account_number_enc);
    const bank = (await listBanks(ctx)).find((x) => x.code === bankCode);
    if (!bank) throw badRequest('Select a supported bank.');
    const { accountName } = await resolveAccount(ctx, accountNumber, bankCode);
    const { recipientCode } = await ctx.payments.createRecipient({ name: accountName, accountNumber, bankCode }).catch((err) => {
      throw err instanceof ProviderError && err.definitive ? new AppError(422, 'recipient_rejected', 'Our payment partner could not accept this account.') : providerUnavailable();
    });
    await ctx.db.query(
      `UPDATE beneficiaries SET bank_code=$3, bank_name=$4, account_number_enc=$5, account_last4=$6, account_name=$7, account_name_verified=true, provider_recipient_code=$8, updated_at=now() WHERE id=$1 AND user_id=$2`,
      [id, actor.id, bank.code, bank.name, encrypt(accountNumber), accountNumber.slice(-4), accountName, recipientCode],
    );
    await audit(ctx.db, actor, 'beneficiary.bank_details_changed', { type: 'beneficiary', id });
  }
  await ctx.db.query(
    `UPDATE beneficiaries SET name = COALESCE($3,name), category = COALESCE($4,category), narration = CASE WHEN $5::boolean THEN $6 ELSE narration END, updated_at = now() WHERE id=$1 AND user_id=$2`,
    [id, actor.id, input.name?.trim() ?? null, input.category ?? null, 'narration' in input, input.narration?.trim() || null],
  );
  await audit(ctx.db, actor, 'beneficiary.updated', { type: 'beneficiary', id }, { fields: Object.keys(input) });
}

export async function archiveBeneficiary(ctx: Ctx, actor: UserActor, id: string) {
  await ownedBeneficiary(ctx.db, actor.id, id);
  if (await linkedRule(ctx.db, 'beneficiary_id', id)) throw conflict('Delete the split rule linked to this beneficiary first, so no salary is redirected silently.');
  await ctx.db.query('UPDATE beneficiaries SET archived_at = now(), updated_at = now() WHERE id = $1', [id]);
  await audit(ctx.db, actor, 'beneficiary.archived', { type: 'beneficiary', id });
}

export function txSummary(t: any) {
  return { id: t.id, reference: t.reference, type: t.type, status: t.status, amount: t.amount, description: t.description, createdAt: t.created_at };
}

export { notify };
