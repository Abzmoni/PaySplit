/**
 * Money is integer minor units (kobo) everywhere in the system. Conversion
 * from user input happens only at the edge, from strings, never via float maths.
 */
export const CURRENCY = 'NGN';

/** "600,000.50" -> 60000050. Rejects more than 2 decimal places. */
export function parseMajor(input: string | number): number {
  const s = String(input).replace(/[,\s₦]/g, '');
  if (!/^\d{1,13}(\.\d{1,2})?$/.test(s)) throw new Error('Invalid amount');
  const [whole, frac = ''] = s.split('.');
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'));
}

/**
 * Percentage of a base, given in basis points (1% = 100bp), rounded DOWN to
 * the kobo. Rounding down guarantees a percentage share never exceeds the
 * base; the sub-kobo residue stays in the salary account as remainder.
 */
export function percentOf(base: number, bp: number): number {
  assertMinor(base, 'base');
  if (!Number.isInteger(bp) || bp < 0 || bp > 10_000) throw new Error('basis points out of range');
  // base <= 1e13 kobo and bp <= 1e4, so the product stays below 2^53.
  return Math.floor((base * bp) / 10_000);
}

export function formatMinor(minor: number, currency = CURRENCY): string {
  return new Intl.NumberFormat('en-NG', { style: 'currency', currency, minimumFractionDigits: 2 }).format(minor / 100);
}

export function assertMinor(n: number, name = 'amount'): void {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`${name} must be a non-negative integer of minor units`);
}
