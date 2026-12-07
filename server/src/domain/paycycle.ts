/**
 * Pay-cycle and expected-date logic, timezone aware. A pay cycle is the
 * calendar month (in the user's timezone) in which salary was confirmed:
 * "2026-12". At most one automatic split runs per user per cycle.
 */

/** Calendar parts of an instant in a given IANA timezone. */
export function zonedParts(at: Date, timeZone: string): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return { year: get('year'), month: get('month'), day: get('day') };
}

export function payCycleOf(at: Date, timeZone: string): string {
  const { year, month } = zonedParts(at, timeZone);
  return `${year}-${String(month).padStart(2, '0')}`;
}

const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** The expected day clamped to the month's length (31 → 30 Nov, 28/29 Feb). */
export function expectedDateIn(year: number, month: number, day: number): string {
  const d = Math.min(day, daysInMonth(year, month));
  return `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * Next expected salary date (YYYY-MM-DD, user's calendar) on or after today.
 * If today is the expected day, today is returned.
 */
export function nextExpectedDate(expectedDay: number, now: Date, timeZone: string): string {
  const { year, month, day } = zonedParts(now, timeZone);
  const thisMonth = expectedDateIn(year, month, expectedDay);
  if (Number(thisMonth.slice(8)) >= day) return thisMonth;
  const ny = month === 12 ? year + 1 : year;
  const nm = month === 12 ? 1 : month + 1;
  return expectedDateIn(ny, nm, expectedDay);
}

export function todayIn(now: Date, timeZone: string): string {
  const { year, month, day } = zonedParts(now, timeZone);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function addDays(isoDate: string, n: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
