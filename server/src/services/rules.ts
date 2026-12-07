import type { Ctx } from '../context.js';
import type { Queryable } from '../db/db.js';
import { config } from '../lib/config.js';
import { planAllocation, validateRuleSet, type RuleInput } from '../domain/allocation.js';
import { AppError, badRequest, conflict, kycRequired, notFound } from '../lib/errors.js';
import { audit, type Actor } from './audit.js';
import { ownedBeneficiary, ownedWallet } from './destinations.js';

type UserActor = Actor & { id: string };

export interface RuleInputDto {
  name: string;
  destinationType: 'wallet' | 'beneficiary';
  destinationId: string;
  method: 'fixed' | 'percentage';
  fixedAmount?: number | null;
  percentBp?: number | null;
  priority: number;
  activate: boolean;
}

export const toRuleInput = (r: any): RuleInput => ({
  id: r.id,
  external: r.destination_type === 'beneficiary' || r.destinationType === 'beneficiary',
  name: r.name,
  method: r.method,
  fixedAmount: r.fixed_amount,
  percentBp: r.percent_bp,
  priority: r.priority,
  createdAt: r.created_at,
});

const RULE_SELECT = `
  SELECT r.*, COALESCE(w.name, b.name) AS destination_name, COALESCE(w.category, b.category) AS destination_category,
         (w.archived_at IS NOT NULL OR b.archived_at IS NOT NULL) AS destination_archived
    FROM split_rules r
    LEFT JOIN wallets w ON w.id = r.wallet_id
    LEFT JOIN beneficiaries b ON b.id = r.beneficiary_id`;

export function ruleDto(r: any, kycApproved: boolean) {
  return {
    id: r.id,
    name: r.name,
    destinationType: r.destination_type,
    destinationId: r.wallet_id ?? r.beneficiary_id,
    destinationName: r.destination_name,
    destinationCategory: r.destination_category,
    method: r.method,
    fixedAmount: r.fixed_amount,
    percentBp: r.percent_bp,
    priority: r.priority,
    status: r.status,
    // Honest operational state: an active rule that cannot run is not shown as fully operational.
    blockedReason: r.status === 'active' && !kycApproved ? 'Identity verification required before this rule can run.' : null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

async function kycApproved(q: Queryable, userId: string) {
  const { rows } = await q.query<{ kyc_status: string }>('SELECT kyc_status FROM users WHERE id = $1', [userId]);
  return rows[0]?.kyc_status === 'approved';
}

export async function listRules(ctx: Ctx, userId: string, status?: string) {
  const { rows } = await ctx.db.query<any>(
    `${RULE_SELECT} WHERE r.user_id = $1 AND r.deleted_at IS NULL AND ($2::text IS NULL OR r.status = $2) ORDER BY r.priority, r.created_at, r.id`,
    [userId, status ?? null],
  );
  const approved = await kycApproved(ctx.db, userId);
  return rows.map((r) => ruleDto(r, approved));
}

async function ownedRule(q: Queryable, userId: string, id: string) {
  const { rows } = await q.query<any>(`${RULE_SELECT} WHERE r.id = $1 AND r.user_id = $2 AND r.deleted_at IS NULL`, [id, userId]);
  if (!rows[0]) throw notFound('Split rule');
  return rows[0];
}

export async function getRule(ctx: Ctx, userId: string, id: string) {
  const r = await ownedRule(ctx.db, userId, id);
  const history = await ctx.db.query<any>(
    `SELECT a.*, e.reference AS execution_reference, e.created_at AS executed_at, e.trigger
       FROM split_allocations a JOIN split_executions e ON e.id = a.execution_id
      WHERE a.rule_id = $1 ORDER BY e.created_at DESC LIMIT 12`,
    [id],
  );
  return {
    ...ruleDto(r, await kycApproved(ctx.db, userId)),
    executions: history.rows.map((a) => ({
      executionId: a.execution_id,
      executionReference: a.execution_reference,
      executedAt: a.executed_at,
      trigger: a.trigger,
      requested: a.requested_amount,
      allocated: a.allocated_amount,
      status: a.status,
      skipReason: a.skip_reason,
    })),
  };
}

function checkAllocation(input: { method: string; fixedAmount?: number | null; percentBp?: number | null }) {
  if (input.method === 'fixed' && !(Number.isSafeInteger(input.fixedAmount) && input.fixedAmount! > 0)) throw badRequest('Enter an amount greater than zero.');
  if (input.method === 'percentage' && !(Number.isInteger(input.percentBp) && input.percentBp! >= 1 && input.percentBp! <= 10_000)) {
    throw badRequest('Enter a percentage between 0.01% and 100%.');
  }
}

/** With the candidate rule active, do all active rules still fit? */
async function assertActiveSetValid(q: Queryable, userId: string, candidate: RuleInput, excludeId?: string) {
  const { rows } = await q.query<any>(`SELECT * FROM split_rules WHERE user_id = $1 AND status = 'active' AND deleted_at IS NULL AND id <> COALESCE($2::uuid, '00000000-0000-0000-0000-000000000000')`, [
    userId,
    excludeId ?? null,
  ]);
  const user = await q.query<{ expected_salary_amount: number | null }>('SELECT expected_salary_amount FROM users WHERE id = $1', [userId]);
  const v = validateRuleSet([...rows.map(toRuleInput), candidate], user.rows[0].expected_salary_amount);
  if (!v.ok) throw new AppError(422, 'over_allocation', v.message!, v);
}

export async function createRule(ctx: Ctx, actor: UserActor, input: RuleInputDto) {
  checkAllocation(input);
  return ctx.db.tx(async (q) => {
    await q.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [actor.id]); // serialise rule edits per user
    const dest = input.destinationType === 'wallet' ? await ownedWallet(q, actor.id, input.destinationId) : await ownedBeneficiary(q, actor.id, input.destinationId);
    if (dest.archived_at) throw badRequest('That destination has been removed.');
    const col = input.destinationType === 'wallet' ? 'wallet_id' : 'beneficiary_id';
    const existing = await q.query<{ id: string }>(`SELECT id FROM split_rules WHERE ${col} = $1 AND deleted_at IS NULL`, [input.destinationId]);
    if (existing.rows[0]) {
      throw new AppError(409, 'rule_exists', 'This destination already has a split rule. Reconfigure that rule instead.', { ruleId: existing.rows[0].id });
    }
    if (input.activate) {
      if (!(await kycApproved(q, actor.id))) throw kycRequired();
      await assertActiveSetValid(q, actor.id, { id: 'new', name: input.name, method: input.method, fixedAmount: input.fixedAmount ?? null, percentBp: input.percentBp ?? null, priority: input.priority, createdAt: new Date() });
    }
    const { rows } = await q.query<{ id: string }>(
      `INSERT INTO split_rules (user_id, name, destination_type, wallet_id, beneficiary_id, method, fixed_amount, percent_bp, priority, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [
        actor.id,
        input.name.trim(),
        input.destinationType,
        input.destinationType === 'wallet' ? input.destinationId : null,
        input.destinationType === 'beneficiary' ? input.destinationId : null,
        input.method,
        input.method === 'fixed' ? input.fixedAmount : null,
        input.method === 'percentage' ? input.percentBp : null,
        input.priority,
        input.activate ? 'active' : 'draft',
      ],
    );
    await audit(q, actor, 'rule.created', { type: 'split_rule', id: rows[0].id }, { method: input.method, fixedAmount: input.fixedAmount ?? null, percentBp: input.percentBp ?? null, priority: input.priority, active: input.activate });
    return { id: rows[0].id };
  });
}

export async function updateRule(ctx: Ctx, actor: UserActor, id: string, input: Partial<Pick<RuleInputDto, 'name' | 'method' | 'fixedAmount' | 'percentBp' | 'priority'>>) {
  return ctx.db.tx(async (q) => {
    await q.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [actor.id]);
    const r = await ownedRule(q, actor.id, id);
    const next = {
      name: input.name?.trim() ?? r.name,
      method: input.method ?? r.method,
      fixedAmount: input.method === 'percentage' ? null : (input.fixedAmount ?? r.fixed_amount),
      percentBp: input.method === 'fixed' ? null : (input.percentBp ?? r.percent_bp),
      priority: input.priority ?? r.priority,
    };
    if (next.method === 'fixed') next.percentBp = null;
    else next.fixedAmount = null;
    checkAllocation(next);
    if (r.status === 'active') await assertActiveSetValid(q, actor.id, { id, ...next, createdAt: r.created_at }, id);
    await q.query(`UPDATE split_rules SET name=$2, method=$3, fixed_amount=$4, percent_bp=$5, priority=$6, updated_at=now() WHERE id=$1`, [
      id,
      next.name,
      next.method,
      next.fixedAmount,
      next.percentBp,
      next.priority,
    ]);
    await audit(q, actor, 'rule.updated', { type: 'split_rule', id }, { before: { method: r.method, fixedAmount: r.fixed_amount, percentBp: r.percent_bp, priority: r.priority }, after: next });
  });
}

export async function setRuleStatus(ctx: Ctx, actor: UserActor, id: string, status: 'active' | 'paused') {
  return ctx.db.tx(async (q) => {
    await q.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [actor.id]);
    const r = await ownedRule(q, actor.id, id);
    if (r.status === status) return;
    if (status === 'active') {
      if (!(await kycApproved(q, actor.id))) throw kycRequired();
      if (r.destination_archived) throw conflict('The destination for this rule has been removed.');
      await assertActiveSetValid(q, actor.id, toRuleInput(r), id);
    }
    await q.query('UPDATE split_rules SET status = $2, updated_at = now() WHERE id = $1', [id, status]);
    await audit(q, actor, status === 'active' ? 'rule.activated' : 'rule.paused', { type: 'split_rule', id });
  });
}

export async function deleteRule(ctx: Ctx, actor: UserActor, id: string) {
  await ownedRule(ctx.db, actor.id, id);
  // Soft delete: historical allocations keep referencing the rule.
  await ctx.db.query('UPDATE split_rules SET deleted_at = now(), status = $2, updated_at = now() WHERE id = $1', [id, 'paused']);
  await audit(ctx.db, actor, 'rule.deleted', { type: 'split_rule', id });
}

/** "What would happen if this salary arrived now?" using the active rules. */
export async function previewRules(ctx: Ctx, userId: string, salary: number) {
  const rules = await listRules(ctx, userId, 'active');
  const plan = planAllocation(salary, salary, rules.map((r) => ({ ...r, createdAt: r.createdAt, external: r.destinationType === 'beneficiary' })), { maxPerTransfer: config.TIER2_MAX_TRANSFER, externalBudget: config.TIER2_DAILY_TRANSFER_LIMIT });
  return {
    salary,
    totalAllocated: plan.totalAllocated,
    remaining: plan.remaining,
    allocations: plan.allocations.map((a) => {
      const r = rules.find((x) => x.id === a.ruleId)!;
      return { ruleId: r.id, ruleName: r.name, destinationName: r.destinationName, destinationType: r.destinationType, priority: r.priority, requested: a.requested, allocated: a.allocated, outcome: a.outcome, skipReason: a.skipReason ?? null };
    }),
  };
}
