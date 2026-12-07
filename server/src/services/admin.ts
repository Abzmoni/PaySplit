import type { Ctx } from '../context.js';
import { mask } from '../lib/crypto.js';
import { notFound } from '../lib/errors.js';
import { listBeneficiaries, listWallets } from './destinations.js';
import { listRules } from './rules.js';
import { getSalaryAccount } from './salaryAccount.js';
import { getExecution, listExecutions } from './splits.js';

export async function overview(ctx: Ctx) {
  const { rows } = await ctx.db.query<any>(
    `SELECT COUNT(*) FILTER (WHERE role='user')::int AS users,
            COUNT(*) FILTER (WHERE role='user' AND kyc_status='approved')::int AS verified,
            COUNT(*) FILTER (WHERE role='user' AND kyc_status<>'approved')::int AS unverified
       FROM users`,
  );
  const salary = await ctx.db.query<any>(`SELECT COALESCE(SUM(amount),0)::bigint AS total, COUNT(*)::int AS n FROM salary_receipts`);
  const execs = await ctx.db.query<any>(`SELECT status, COUNT(*)::int AS n FROM split_executions GROUP BY status`);
  const transfers = await ctx.db.query<any>(`SELECT status, COUNT(*)::int AS n FROM transactions WHERE type='beneficiary_transfer' GROUP BY status`);
  const recon = await ctx.db.query<any>('SELECT id, finished_at, mismatches FROM reconciliation_runs ORDER BY started_at DESC LIMIT 1');
  const failedJobs = await ctx.db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM jobs WHERE status='failed'`);
  return {
    ...rows[0],
    totalSalaryPaid: salary.rows[0].total,
    salaryPayments: salary.rows[0].n,
    executionsByStatus: Object.fromEntries(execs.rows.map((r) => [r.status, r.n])),
    transfersByStatus: Object.fromEntries(transfers.rows.map((r) => [r.status, r.n])),
    lastReconciliation: recon.rows[0] ?? null,
    failedJobs: failedJobs.rows[0].n,
    provider: ctx.payments.name,
    providerSimulated: ctx.payments.simulated,
  };
}

export async function listUsers(ctx: Ctx, q: string | undefined, page: number, pageSize: number) {
  const { rows } = await ctx.db.query<any>(
    `SELECT u.id, u.email, u.first_name, u.last_name, u.kyc_status, u.country, u.created_at, u.email_verified_at,
            sa.status AS account_status, sa.account_number, COUNT(*) OVER()::int AS total
       FROM users u LEFT JOIN salary_accounts sa ON sa.user_id = u.id
      WHERE u.role = 'user' AND ($1::text IS NULL OR u.email ILIKE $1 OR (u.first_name || ' ' || u.last_name) ILIKE $1)
      ORDER BY u.created_at DESC LIMIT $2 OFFSET $3`,
    [q ? `%${q.replace(/[%_\\]/g, '')}%` : null, pageSize, (page - 1) * pageSize],
  );
  return {
    total: rows[0]?.total ?? 0,
    items: rows.map((u) => ({
      id: u.id,
      email: u.email,
      name: `${u.first_name} ${u.last_name}`,
      kycStatus: u.kyc_status,
      country: u.country,
      emailVerified: Boolean(u.email_verified_at),
      salaryAccountStatus: u.account_status ?? 'not_started',
      salaryAccountMasked: u.account_number ? mask(u.account_number) : null,
      payInEligible: u.kyc_status === 'approved' && u.account_status === 'active',
      payInIneligibleReason:
        u.kyc_status !== 'approved' ? 'Identity not verified' : u.account_status !== 'active' ? 'Salary account not active' : null,
      createdAt: u.created_at,
    })),
  };
}

export async function userDetail(ctx: Ctx, userId: string) {
  const { rows } = await ctx.db.query<any>(`SELECT * FROM users WHERE id = $1 AND role = 'user'`, [userId]);
  const u = rows[0];
  if (!u) throw notFound('User');
  const [account, wallets, beneficiaries, rules, executions, receipts] = await Promise.all([
    getSalaryAccount(ctx, userId),
    listWallets(ctx, userId),
    listBeneficiaries(ctx, userId),
    listRules(ctx, userId),
    listExecutions(ctx, userId, 1, 20),
    ctx.db.query<any>('SELECT * FROM salary_receipts WHERE user_id = $1 ORDER BY received_at DESC LIMIT 20', [userId]),
  ]);
  return {
    profile: {
      id: u.id,
      email: u.email,
      name: `${u.first_name} ${u.last_name}`,
      country: u.country,
      phoneMasked: u.phone ? mask(u.phone, 3) : null,
      kycStatus: u.kyc_status,
      expectedSalaryDay: u.expected_salary_day,
      createdAt: u.created_at,
      lastLoginAt: u.last_login_at,
    },
    salaryAccount: account && { ...account, accountNumber: account.accountNumber ? mask(account.accountNumber) : null },
    wallets,
    beneficiaries,
    rules,
    executions: executions.items,
    salaryReceipts: receipts.rows.map(receiptDto),
  };
}

function receiptDto(r: any) {
  return {
    id: r.id,
    userId: r.user_id,
    amount: r.amount,
    source: r.source,
    providerReference: r.provider_reference,
    payCycle: r.pay_cycle,
    splitStatus: r.split_status,
    splitNote: r.split_note,
    receivedAt: r.received_at,
    userName: r.first_name ? `${r.first_name} ${r.last_name}` : undefined,
  };
}

export async function listSalaryReceipts(ctx: Ctx, f: { q?: string; status?: string; from?: string; to?: string; page: number; pageSize: number }) {
  const { rows } = await ctx.db.query<any>(
    `SELECT r.*, u.first_name, u.last_name, COUNT(*) OVER()::int AS total
       FROM salary_receipts r JOIN users u ON u.id = r.user_id
      WHERE ($1::text IS NULL OR u.email ILIKE $1 OR (u.first_name || ' ' || u.last_name) ILIKE $1 OR r.provider_reference ILIKE $1)
        AND ($2::text IS NULL OR r.split_status = $2)
        AND ($3::date IS NULL OR r.received_at >= $3::date)
        AND ($4::date IS NULL OR r.received_at < $4::date + interval '1 day')
      ORDER BY r.received_at DESC LIMIT $5 OFFSET $6`,
    [f.q ? `%${f.q.replace(/[%_\\]/g, '')}%` : null, f.status ?? null, f.from ?? null, f.to ?? null, f.pageSize, (f.page - 1) * f.pageSize],
  );
  return { total: rows[0]?.total ?? 0, items: rows.map(receiptDto) };
}

export async function listPayIns(ctx: Ctx, page: number, pageSize: number) {
  const { rows } = await ctx.db.query<any>(
    `SELECT p.*, u.first_name, u.last_name, a.first_name AS admin_first, e.id AS execution_id, e.status AS execution_status, COUNT(*) OVER()::int AS total
       FROM admin_payins p JOIN users u ON u.id = p.user_id JOIN users a ON a.id = p.admin_id
       LEFT JOIN split_executions e ON e.salary_receipt_id = p.salary_receipt_id
      ORDER BY p.created_at DESC LIMIT $1 OFFSET $2`,
    [pageSize, (page - 1) * pageSize],
  );
  return { total: rows[0]?.total ?? 0, items: rows.map(payInDto) };
}

function payInDto(p: any) {
  return {
    id: p.id,
    reference: p.provider_reference,
    userId: p.user_id,
    userName: `${p.first_name} ${p.last_name}`,
    adminName: p.admin_first,
    amount: p.amount,
    provider: p.provider,
    status: p.status,
    checkoutUrl: p.status === 'initiated' ? p.checkout_url : null,
    failureReason: p.failure_reason,
    executionId: p.execution_id,
    executionStatus: p.execution_status,
    createdAt: p.created_at,
  };
}

export async function getPayIn(ctx: Ctx, ref: string) {
  const { rows } = await ctx.db.query<any>(
    `SELECT p.*, u.first_name, u.last_name, a.first_name AS admin_first, e.id AS execution_id, e.status AS execution_status
       FROM admin_payins p JOIN users u ON u.id = p.user_id JOIN users a ON a.id = p.admin_id
       LEFT JOIN split_executions e ON e.salary_receipt_id = p.salary_receipt_id WHERE p.provider_reference = $1`,
    [ref],
  );
  if (!rows[0]) throw notFound('Pay-in');
  const p = payInDto(rows[0]);
  const receipt = rows[0].salary_receipt_id
    ? (await ctx.db.query<any>('SELECT split_status, split_note FROM salary_receipts WHERE id = $1', [rows[0].salary_receipt_id])).rows[0]
    : null;
  return { ...p, receipt, execution: p.executionId ? await getExecution(ctx, null, p.executionId) : null };
}

export async function reconciliationRuns(ctx: Ctx) {
  const { rows } = await ctx.db.query<any>('SELECT * FROM reconciliation_runs ORDER BY started_at DESC LIMIT 20');
  return rows;
}

export async function auditLog(ctx: Ctx, page: number, pageSize: number, action?: string) {
  const { rows } = await ctx.db.query<any>(
    `SELECT l.*, u.email AS actor_email, COUNT(*) OVER()::int AS total FROM audit_logs l LEFT JOIN users u ON u.id = l.actor_id
      WHERE ($3::text IS NULL OR l.action LIKE $3 || '%')
      ORDER BY l.created_at DESC LIMIT $1 OFFSET $2`,
    [pageSize, (page - 1) * pageSize, action ?? null],
  );
  return {
    total: rows[0]?.total ?? 0,
    items: rows.map((l) => ({ id: l.id, actor: l.actor_email ?? l.actor_role, actorRole: l.actor_role, action: l.action, targetType: l.target_type, targetId: l.target_id, metadata: l.metadata, ip: l.ip, createdAt: l.created_at })),
  };
}
