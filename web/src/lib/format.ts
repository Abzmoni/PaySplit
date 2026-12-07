/** Money is integer kobo end to end. These helpers are the only place we convert. */
const ngn = new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const ngnShort = new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', maximumFractionDigits: 0 });

export const money = (kobo: number | null | undefined) => (kobo == null ? '—' : ngn.format(kobo / 100));
export const moneyShort = (kobo: number | null | undefined) => (kobo == null ? '—' : ngnShort.format(Math.floor(kobo / 100)));

/** "600,000.50" → 60000050 kobo, string-based (no float maths). Returns null if invalid. */
export function toKobo(input: string): number | null {
  const s = input.replace(/[,\s₦]/g, '');
  if (!/^\d{1,13}(\.\d{0,2})?$/.test(s)) return null;
  const [whole, frac = ''] = s.split('.');
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'));
}

/** ₦1.2m / ₦600k style for chart axes. */
export function moneyCompact(kobo: number) {
  const n = Math.abs(kobo / 100);
  const sign = kobo < 0 ? '-' : '';
  if (n >= 1_000_000) return `${sign}₦${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1).replace(/\.0$/, '')}m`;
  if (n >= 1_000) return `${sign}₦${Math.round(n / 1_000)}k`;
  return `${sign}₦${Math.round(n)}`;
}

export const fromKobo = (kobo: number | null | undefined) => (kobo == null ? '' : (kobo / 100).toFixed(2).replace(/\.00$/, ''));

/** "12.5" → 1250 basis points. */
export function toBp(input: string): number | null {
  const s = input.trim().replace('%', '');
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) return null;
  const [w, f = ''] = s.split('.');
  const bp = Number(w) * 100 + Number(f.padEnd(2, '0'));
  return bp >= 1 && bp <= 10000 ? bp : null;
}
export const pct = (bp: number | null | undefined) => (bp == null ? '—' : `${(bp / 100).toLocaleString('en-NG', { maximumFractionDigits: 2 })}%`);

export const allocationLabel = (r: { method: string; fixedAmount?: number | null; percentBp?: number | null }) => (r.method === 'fixed' ? money(r.fixedAmount) : `${pct(r.percentBp)} of salary`);

const dtf = new Intl.DateTimeFormat('en-NG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos' });
const df = new Intl.DateTimeFormat('en-NG', { dateStyle: 'medium', timeZone: 'Africa/Lagos' });
export const dateTime = (d: string | Date | null | undefined) => (d ? dtf.format(new Date(d)) : '—');
const stampDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'Africa/Lagos' });
const stampTime = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Africa/Lagos' });
/** "Nov 21, 2025 | 12:00PM", as in the designs. */
export const stamp = (d: string | Date | null | undefined) => (d ? `${stampDate.format(new Date(d))} | ${stampTime.format(new Date(d)).replace(' ', '')}` : '—');
export const shortDate = (d: string | Date | null | undefined) => (d ? stampDate.format(new Date(d)) : '—');
export const date = (d: string | Date | null | undefined) => (d ? df.format(new Date(d)) : '—');
/** For YYYY-MM-DD calendar dates (no timezone shift). */
export const calendarDate = (iso: string) => new Intl.DateTimeFormat('en-NG', { dateStyle: 'full', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
export const cycleLabel = (cycle: string) => new Intl.DateTimeFormat('en-NG', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${cycle}-01T00:00:00Z`));

export const TX_TYPE: Record<string, string> = {
  salary_credit: 'Salary received',
  wallet_allocation: 'Wallet allocation',
  beneficiary_transfer: 'Beneficiary transfer',
  wallet_to_salary: 'Wallet → salary account',
};

/** Short category shown as a pill in tables. */
export const TX_CATEGORY: Record<string, string> = {
  salary_credit: 'Salary',
  wallet_allocation: 'Wallet',
  beneficiary_transfer: 'Beneficiary',
  wallet_to_salary: 'Moved back',
};

export const KYC_LABEL: Record<string, string> = {
  not_started: 'Not started',
  in_progress: 'In progress',
  pending_review: 'Pending review',
  action_required: 'Action required',
  approved: 'Verified',
  rejected: 'Rejected',
  not_applicable: 'N/A',
};

export const EXEC_LABEL: Record<string, string> = {
  pending: 'Pending',
  successful: 'Successful',
  partially_completed: 'Partially completed',
  failed: 'Failed',
};

export const titleCase = (s: string) => s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

export function greeting(now = new Date()) {
  const h = Number(new Intl.DateTimeFormat('en-NG', { hour: 'numeric', hour12: false, timeZone: 'Africa/Lagos' }).format(now));
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export function downloadUrl(path: string) {
  const a = document.createElement('a');
  a.href = `/api${path}`;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
