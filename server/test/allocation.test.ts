import { describe, expect, it } from 'vitest';
import { planAllocation, validateRuleSet, type RuleInput } from '../src/domain/allocation.js';
import { parseMajor, percentOf } from '../src/lib/money.js';
import { expectedDateIn, nextExpectedDate, payCycleOf } from '../src/domain/paycycle.js';

let n = 0;
const rule = (p: Partial<RuleInput> & Pick<RuleInput, 'method'>): RuleInput => ({
  id: `r${++n}`,
  name: `rule ${n}`,
  fixedAmount: null,
  percentBp: null,
  priority: 5,
  createdAt: new Date(2026, 0, 1, 0, 0, n),
  ...p,
});

const NGN = (naira: number) => naira * 100;

describe('allocation engine', () => {
  it('splits the brief example exactly (600k: 10%, 100k, 50k, save 200k)', () => {
    const rules = [
      rule({ name: 'Tithe', method: 'percentage', percentBp: 1000, priority: 1 }),
      rule({ name: 'Mum', method: 'fixed', fixedAmount: NGN(100_000), priority: 2 }),
      rule({ name: 'Brother', method: 'fixed', fixedAmount: NGN(50_000), priority: 3 }),
      rule({ name: 'Savings', method: 'fixed', fixedAmount: NGN(200_000), priority: 4 }),
    ];
    const plan = planAllocation(NGN(600_000), NGN(600_000), rules);
    expect(plan.allocations.map((a) => a.allocated)).toEqual([NGN(60_000), NGN(100_000), NGN(50_000), NGN(200_000)]);
    expect(plan.totalAllocated).toBe(NGN(410_000));
    expect(plan.remaining).toBe(NGN(190_000));
  });

  it('computes percentages from the original salary, not what is left', () => {
    const rules = [rule({ method: 'fixed', fixedAmount: NGN(500_000), priority: 1 }), rule({ method: 'percentage', percentBp: 1000, priority: 2 })];
    const plan = planAllocation(NGN(600_000), NGN(600_000), rules);
    expect(plan.allocations[1].requested).toBe(NGN(60_000));
    expect(plan.allocations[1].outcome).toBe('allocate');
  });

  it('skips (never part-pays) a rule that cannot be fully funded, and keeps going', () => {
    const rules = [
      rule({ method: 'fixed', fixedAmount: NGN(400_000), priority: 1 }),
      rule({ method: 'fixed', fixedAmount: NGN(300_000), priority: 2 }),
      rule({ method: 'fixed', fixedAmount: NGN(100_000), priority: 3 }),
    ];
    const plan = planAllocation(NGN(600_000), NGN(600_000), rules);
    expect(plan.allocations.map((a) => a.outcome)).toEqual(['allocate', 'skip', 'allocate']);
    expect(plan.allocations[1]).toMatchObject({ skipReason: 'insufficient_funds', requested: NGN(300_000), availableBefore: NGN(200_000), allocated: 0 });
    expect(plan.remaining).toBe(NGN(100_000));
  });

  it('orders by priority, then creation time, deterministically', () => {
    const late = rule({ method: 'fixed', fixedAmount: 100, priority: 2, createdAt: new Date(2026, 5, 1) });
    const early = rule({ method: 'fixed', fixedAmount: 100, priority: 2, createdAt: new Date(2026, 0, 1) });
    const first = rule({ method: 'fixed', fixedAmount: 100, priority: 1, createdAt: new Date(2027, 0, 1) });
    const plan = planAllocation(1000, 1000, [late, early, first]);
    expect(plan.allocations.map((a) => a.ruleId)).toEqual([first.id, early.id, late.id]);
  });

  it('rounds percentage shares down to the kobo so they never exceed the salary', () => {
    const rules = [1, 2, 3].map(() => rule({ method: 'percentage', percentBp: 3333 }));
    const plan = planAllocation(100_001, 100_001, rules);
    for (const a of plan.allocations) expect(a.allocated).toBe(33_330); // 100001 * 0.3333 = 33330.33
    expect(plan.totalAllocated + plan.remaining).toBe(100_001);
  });

  it('never creates or loses money (property check over random rule sets)', () => {
    for (let i = 0; i < 2000; i++) {
      const base = Math.floor(Math.random() * 1e9) + 1;
      const available = Math.floor(Math.random() * base);
      const rules = Array.from({ length: Math.floor(Math.random() * 8) }, () =>
        Math.random() < 0.5
          ? rule({ method: 'fixed', fixedAmount: Math.floor(Math.random() * base) + 1, priority: 1 + Math.floor(Math.random() * 10) })
          : rule({ method: 'percentage', percentBp: 1 + Math.floor(Math.random() * 10_000), priority: 1 + Math.floor(Math.random() * 10) }),
      );
      const plan = planAllocation(base, available, rules);
      expect(plan.totalAllocated + plan.remaining).toBe(available);
      expect(plan.remaining).toBeGreaterThanOrEqual(0);
      for (const a of plan.allocations) {
        expect(Number.isInteger(a.allocated)).toBe(true);
        expect(a.allocated === 0 || a.allocated === a.requested).toBe(true);
      }
    }
  });

  it('rejects available funds greater than the salary and non-integer money', () => {
    expect(() => planAllocation(100, 200, [])).toThrow();
    expect(() => planAllocation(100.5, 100, [])).toThrow();
  });

  it('validates rule sets against 100% and the expected salary', () => {
    expect(validateRuleSet([rule({ method: 'percentage', percentBp: 6000 }), rule({ method: 'percentage', percentBp: 5000 })]).ok).toBe(false);
    expect(validateRuleSet([rule({ method: 'fixed', fixedAmount: NGN(500_000) }), rule({ method: 'percentage', percentBp: 2000 })], NGN(600_000)).ok).toBe(false);
    expect(validateRuleSet([rule({ method: 'fixed', fixedAmount: NGN(400_000) }), rule({ method: 'percentage', percentBp: 1000 })], NGN(600_000)).ok).toBe(true);
  });
});

describe('money parsing', () => {
  it('parses major units from strings without floating point', () => {
    expect(parseMajor('600,000')).toBe(60_000_000);
    expect(parseMajor('0.10')).toBe(10);
    expect(parseMajor('1234.5')).toBe(123_450);
    expect(() => parseMajor('1.234')).toThrow();
    expect(() => parseMajor('-5')).toThrow();
    expect(percentOf(60_000_000, 1000)).toBe(6_000_000);
  });
});

describe('pay cycles', () => {
  it('clamps the expected day to the month length', () => {
    expect(expectedDateIn(2026, 2, 31)).toBe('2026-02-28');
    expect(expectedDateIn(2028, 2, 30)).toBe('2028-02-29');
    expect(expectedDateIn(2026, 11, 31)).toBe('2026-11-30');
  });
  it('finds the next expected date in the user timezone', () => {
    // 23:30 UTC on 30 Nov is already 1 Dec in Lagos (UTC+1).
    const now = new Date('2026-11-30T23:30:00Z');
    expect(payCycleOf(now, 'Africa/Lagos')).toBe('2026-12');
    expect(nextExpectedDate(25, now, 'Africa/Lagos')).toBe('2026-12-25');
    expect(nextExpectedDate(1, now, 'Africa/Lagos')).toBe('2026-12-01');
    expect(nextExpectedDate(31, new Date('2026-12-31T12:00:00Z'), 'Africa/Lagos')).toBe('2026-12-31');
  });
});

describe('tier limits on external transfers', () => {
  const r = (id: string, amount: number, priority: number, external: boolean) => ({ id, name: id, method: 'fixed' as const, fixedAmount: amount, percentBp: null, priority, createdAt: '2026-01-01', external });

  it('skips a beneficiary transfer above the per-transfer cap, never part-paying it', () => {
    const plan = planAllocation(600_000_00, 600_000_00, [r('mum', 150_000_00, 1, true), r('save', 200_000_00, 2, false)], { maxPerTransfer: 100_000_00 });
    expect(plan.allocations[0]).toMatchObject({ outcome: 'skip', skipReason: 'limit_exceeded', allocated: 0 });
    expect(plan.allocations[1]).toMatchObject({ outcome: 'allocate', allocated: 200_000_00 });
    expect(plan.remaining).toBe(400_000_00);
  });

  it('draws external transfers down from the remaining daily budget; wallets are not limited', () => {
    const plan = planAllocation(600_000_00, 600_000_00, [r('a', 60_000_00, 1, true), r('b', 50_000_00, 2, true), r('w', 300_000_00, 3, false)], { externalBudget: 100_000_00 });
    expect(plan.allocations.map((a) => a.outcome)).toEqual(['allocate', 'skip', 'allocate']);
    expect(plan.allocations[1].skipReason).toBe('limit_exceeded');
    expect(plan.totalAllocated + plan.remaining).toBe(600_000_00);
  });
});
