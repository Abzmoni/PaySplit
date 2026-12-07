import { assertMinor, percentOf } from '../lib/money.js';

/**
 * The allocation engine. Pure and deterministic: no I/O, no provider code.
 *
 * Rules (from the PRD):
 *  - Only active rules are evaluated, in ascending priority (1 = first);
 *    ties go to the earlier-created rule, then id for full determinism.
 *  - Percentage rules take a share of the ORIGINAL confirmed salary (base),
 *    which never shrinks as earlier rules run. Shares round DOWN to the kobo.
 *  - Each rule is checked against what is left after earlier allocations.
 *    A rule that cannot be funded in full is SKIPPED, never part-paid, and
 *    evaluation continues with the next rule.
 *  - Transfers to external beneficiaries also respect the user's tier limits
 *    (a per-transfer cap and a remaining 24-hour budget). A rule over a limit
 *    is skipped with 'limit_exceeded', again never part-paid.
 *  - Whatever is left stays in the salary account.
 *
 * Invariant: sum(allocated) + remaining === available, always.
 */

export interface RuleInput {
  id: string;
  name: string;
  method: 'fixed' | 'percentage';
  fixedAmount: number | null;
  percentBp: number | null;
  priority: number;
  createdAt: Date | string;
  /** True for external beneficiary transfers, which count against tier limits. */
  external?: boolean;
}

export type SkipReason = 'insufficient_funds' | 'zero_amount' | 'limit_exceeded';

/** Tier limits for external transfers, in kobo. Omit for no limit. */
export interface TransferLimits {
  maxPerTransfer?: number;
  /** What is left of the rolling 24-hour external transfer allowance. */
  externalBudget?: number;
}

export interface PlannedAllocation {
  ruleId: string;
  seq: number;
  requested: number;
  allocated: number;
  availableBefore: number;
  outcome: 'allocate' | 'skip';
  skipReason?: SkipReason;
}

export interface AllocationPlan {
  base: number;
  available: number;
  allocations: PlannedAllocation[];
  totalAllocated: number;
  remaining: number;
}

export function orderRules<T extends RuleInput>(rules: T[]): T[] {
  return [...rules].sort(
    (a, b) =>
      a.priority - b.priority ||
      new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() ||
      a.id.localeCompare(b.id),
  );
}

export function requestedAmount(rule: RuleInput, base: number): number {
  if (rule.method === 'fixed') {
    assertMinor(rule.fixedAmount ?? -1, 'fixedAmount');
    return rule.fixedAmount!;
  }
  return percentOf(base, rule.percentBp ?? -1);
}

/**
 * @param base       the confirmed salary amount percentages are computed from
 * @param available  funds that may be distributed (<= base); usually equal to base
 */
export function planAllocation(base: number, available: number, rules: RuleInput[], limits: TransferLimits = {}): AllocationPlan {
  assertMinor(base, 'base');
  assertMinor(available, 'available');
  if (available > base) throw new Error('available funds cannot exceed the salary being split');

  let remaining = available;
  let budget = limits.externalBudget ?? Number.POSITIVE_INFINITY;
  const perTransfer = limits.maxPerTransfer ?? Number.POSITIVE_INFINITY;
  const allocations: PlannedAllocation[] = orderRules(rules).map((rule, i) => {
    const requested = requestedAmount(rule, base);
    const availableBefore = remaining;
    if (requested === 0) {
      return { ruleId: rule.id, seq: i + 1, requested, allocated: 0, availableBefore, outcome: 'skip', skipReason: 'zero_amount' };
    }
    if (requested > remaining) {
      return { ruleId: rule.id, seq: i + 1, requested, allocated: 0, availableBefore, outcome: 'skip', skipReason: 'insufficient_funds' };
    }
    if (rule.external && (requested > perTransfer || requested > budget)) {
      return { ruleId: rule.id, seq: i + 1, requested, allocated: 0, availableBefore, outcome: 'skip', skipReason: 'limit_exceeded' };
    }
    if (rule.external) budget -= requested;
    remaining -= requested;
    return { ruleId: rule.id, seq: i + 1, requested, allocated: requested, availableBefore, outcome: 'allocate' };
  });

  const totalAllocated = allocations.reduce((s, a) => s + a.allocated, 0);
  if (totalAllocated + remaining !== available) throw new Error('allocation invariant violated'); // defensive; cannot happen
  return { base, available, allocations, totalAllocated, remaining };
}

/**
 * Static validation of a rule set against an (optional) expected salary:
 * percentages may not total more than 100%, and with an expected salary the
 * planned total may not exceed it.
 */
export function validateRuleSet(rules: RuleInput[], expectedSalary?: number | null): { ok: boolean; totalPercentBp: number; totalFixed: number; projected?: number; message?: string } {
  const totalPercentBp = rules.filter((r) => r.method === 'percentage').reduce((s, r) => s + (r.percentBp ?? 0), 0);
  const totalFixed = rules.filter((r) => r.method === 'fixed').reduce((s, r) => s + (r.fixedAmount ?? 0), 0);
  if (totalPercentBp > 10_000) {
    return { ok: false, totalPercentBp, totalFixed, message: `Percentage rules add up to ${(totalPercentBp / 100).toFixed(2)}%, which is more than 100% of your salary.` };
  }
  if (expectedSalary) {
    const projected = totalFixed + rules.filter((r) => r.method === 'percentage').reduce((s, r) => s + percentOf(expectedSalary, r.percentBp ?? 0), 0);
    if (projected > expectedSalary) {
      return { ok: false, totalPercentBp, totalFixed, projected, message: 'Your active rules would allocate more than your expected salary.' };
    }
    return { ok: true, totalPercentBp, totalFixed, projected };
  }
  return { ok: true, totalPercentBp, totalFixed };
}
