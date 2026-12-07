import PDFDocument from 'pdfkit';
import type { Ctx } from '../context.js';
import { notFound } from '../lib/errors.js';
import { formatMinor } from '../lib/money.js';

export interface TxFilter {
  type?: string;
  status?: string;
  walletId?: string;
  beneficiaryId?: string;
  from?: string; // ISO date
  to?: string; // ISO date (inclusive)
  q?: string;
  page: number;
  pageSize: number;
}

function where(userId: string | null, f: Partial<TxFilter>) {
  const clauses: string[] = [];
  const params: unknown[] = [];
  const add = (sql: string, v: unknown) => {
    params.push(v);
    clauses.push(sql.replace('?', `$${params.length}`));
  };
  if (userId) add('t.user_id = ?', userId);
  if (f.type) add('t.type = ?', f.type);
  if (f.status) add('t.status = ?', f.status);
  if (f.walletId) add('t.wallet_id = ?', f.walletId);
  if (f.beneficiaryId) add('t.beneficiary_id = ?', f.beneficiaryId);
  if (f.from) add('t.created_at >= ?::date', f.from);
  if (f.to) add(`t.created_at < (?::date + interval '1 day')`, f.to);
  if (f.q) {
    params.push(`%${f.q.replace(/[%_\\]/g, '')}%`);
    clauses.push(`(t.reference ILIKE $${params.length} OR t.description ILIKE $${params.length} OR t.destination_label ILIKE $${params.length})`);
  }
  return { sql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
}

export function txDto(t: any) {
  return {
    id: t.id,
    reference: t.reference,
    type: t.type,
    status: t.status,
    amount: t.amount,
    fee: t.fee,
    currency: t.currency,
    description: t.description,
    source: t.source_label,
    destination: t.destination_label,
    walletId: t.wallet_id,
    beneficiaryId: t.beneficiary_id,
    ruleId: t.rule_id,
    executionId: t.execution_id,
    providerReference: t.provider_reference,
    failureReason: t.failure_reason,
    attempts: t.attempts,
    createdAt: t.created_at,
    completedAt: t.completed_at,
  };
}

export async function listTransactions(ctx: Ctx, userId: string | null, f: TxFilter) {
  const w = where(userId, f);
  const { rows } = await ctx.db.query<any>(
    `SELECT t.*, COUNT(*) OVER()::int AS total FROM transactions t ${w.sql} ORDER BY t.created_at DESC, t.id LIMIT ${f.pageSize} OFFSET ${(f.page - 1) * f.pageSize}`,
    w.params,
  );
  return { total: rows[0]?.total ?? 0, page: f.page, pageSize: f.pageSize, items: rows.map(txDto) };
}

export async function getTransaction(ctx: Ctx, userId: string, id: string) {
  const { rows } = await ctx.db.query<any>(
    `SELECT t.*, r.name AS rule_name, e.reference AS execution_reference
       FROM transactions t LEFT JOIN split_rules r ON r.id = t.rule_id LEFT JOIN split_executions e ON e.id = t.execution_id
      WHERE t.id = $1 AND t.user_id = $2`,
    [id, userId],
  );
  const t = rows[0];
  if (!t) throw notFound('Transaction');
  const ledger = await ctx.db.query<any>(
    `SELECT je.kind, je.memo, je.created_at, jl.direction, jl.amount, la.code
       FROM journal_entries je JOIN journal_lines jl ON jl.entry_id = je.id JOIN ledger_accounts la ON la.id = jl.account_id
      WHERE je.transaction_id = $1 ORDER BY je.created_at, jl.direction DESC`,
    [id],
  );
  return {
    ...txDto(t),
    ruleName: t.rule_name,
    executionReference: t.execution_reference,
    receiptAvailable: t.status === 'success',
    // Account codes are mapped to friendly labels; internal ids are not exposed.
    ledger: ledger.rows.map((l) => ({
      kind: l.kind,
      memo: l.memo,
      at: l.created_at,
      direction: l.direction,
      amount: l.amount,
      account: l.code.startsWith('sys:clearing') || l.code === 'sys:provider_clearing' ? 'Provider settlement' : l.code === 'sys:transfers_in_flight' ? 'Transfers in flight' : l.code.endsWith(':salary') ? 'Salary account' : 'Wallet',
    })),
  };
}

const TYPE_LABEL: Record<string, string> = {
  salary_credit: 'Salary received',
  wallet_allocation: 'Wallet allocation',
  beneficiary_transfer: 'Beneficiary transfer',
  wallet_to_salary: 'Wallet to salary account',
};

/**
 * Statement: every movement in the period with signed effect on the user's
 * money held at PaySplit (salary + wallets). Internal moves net to zero;
 * failed transfers have no net effect. Totals reconcile with the ledger.
 */
export async function statementRows(ctx: Ctx, userId: string, from: string, to: string) {
  const { rows } = await ctx.db.query<any>(
    `SELECT * FROM transactions WHERE user_id = $1 AND created_at >= $2::date AND created_at < ($3::date + interval '1 day') ORDER BY created_at, id`,
    [userId, from, to],
  );
  const totals = { received: 0, sentToBeneficiaries: 0, allocatedToWallets: 0, movedToSalary: 0, pending: 0 };
  for (const t of rows) {
    if (t.type === 'salary_credit' && t.status === 'success') totals.received += t.amount;
    if (t.type === 'beneficiary_transfer' && t.status === 'success') totals.sentToBeneficiaries += t.amount;
    if (t.type === 'beneficiary_transfer' && (t.status === 'pending' || t.status === 'retrying')) totals.pending += t.amount;
    if (t.type === 'wallet_allocation' && t.status === 'success') totals.allocatedToWallets += t.amount;
    if (t.type === 'wallet_to_salary' && t.status === 'success') totals.movedToSalary += t.amount;
  }
  return { rows, totals, netChange: totals.received - totals.sentToBeneficiaries - totals.pending };
}

const csvCell = (v: unknown) => {
  const s = String(v ?? '');
  // Neutralise spreadsheet formula injection and quote.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
};

export async function statementCsv(ctx: Ctx, userId: string, from: string, to: string): Promise<string> {
  const { rows, totals, netChange } = await statementRows(ctx, userId, from, to);
  const head = ['Date', 'Reference', 'Type', 'Description', 'From', 'To', 'Status', 'Amount (NGN)'];
  const lines = rows.map((t) =>
    [new Date(t.created_at).toISOString(), t.reference, TYPE_LABEL[t.type], t.description, t.source_label, t.destination_label, t.status, (t.amount / 100).toFixed(2)].map(csvCell).join(','),
  );
  const summary = [
    '',
    `${csvCell('Salary received')},${csvCell((totals.received / 100).toFixed(2))}`,
    `${csvCell('Allocated to wallets')},${csvCell((totals.allocatedToWallets / 100).toFixed(2))}`,
    `${csvCell('Sent to beneficiaries')},${csvCell((totals.sentToBeneficiaries / 100).toFixed(2))}`,
    `${csvCell('Pending transfers')},${csvCell((totals.pending / 100).toFixed(2))}`,
    `${csvCell('Moved wallet to salary')},${csvCell((totals.movedToSalary / 100).toFixed(2))}`,
    `${csvCell('Net change in funds held at PaySplit')},${csvCell((netChange / 100).toFixed(2))}`,
  ];
  return [head.map(csvCell).join(','), ...lines, ...summary].join('\r\n');
}

function pdfBuffer(build: (doc: PDFKit.PDFDocument) => void): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: 'PaySplit', Author: 'PaySplit' } });
    const chunks: Buffer[] = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    build(doc);
    doc.end();
  });
}

function header(doc: PDFKit.PDFDocument, title: string, sub: string) {
  doc.rect(0, 0, doc.page.width, 84).fill('#0b1b2e');
  doc.fill('#ffffff').fontSize(20).font('Helvetica-Bold').text('PaySplit', 48, 30);
  doc.fontSize(10).font('Helvetica').text('Sandbox environment - no real money moves', 48, 56);
  doc.fill('#0b1526').fontSize(16).font('Helvetica-Bold').text(title, 48, 110);
  doc.fontSize(10).font('Helvetica').fill('#64748b').text(sub, 48, 132);
  doc.moveDown(2);
}

// PDFKit's built-in fonts have no Naira glyph, so PDFs spell the currency code.
const ngn = (minor: number) => `NGN ${(minor / 100).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export async function statementPdf(ctx: Ctx, userId: string, from: string, to: string): Promise<Buffer> {
  const user = (await ctx.db.query<any>('SELECT first_name, last_name, email FROM users WHERE id = $1', [userId])).rows[0];
  const acct = (await ctx.db.query<any>('SELECT account_number, bank_name FROM salary_accounts WHERE user_id = $1', [userId])).rows[0];
  const { rows, totals, netChange } = await statementRows(ctx, userId, from, to);
  return pdfBuffer((doc) => {
    header(doc, 'Account statement', `${user.first_name} ${user.last_name}  |  ${from} to ${to}${acct?.account_number ? `  |  ${acct.bank_name} ${acct.account_number}` : ''}`);
    const summary: [string, number][] = [
      ['Salary received', totals.received],
      ['Allocated to wallets', totals.allocatedToWallets],
      ['Sent to beneficiaries', totals.sentToBeneficiaries],
      ['Pending transfers', totals.pending],
      ['Net change in funds held', netChange],
    ];
    let y = 160;
    for (const [k, v] of summary) {
      doc.fill('#0b1526').fontSize(10).font('Helvetica').text(k, 48, y).font('Helvetica-Bold').text(ngn(v), 300, y, { width: 240, align: 'right' });
      y += 16;
    }
    y += 16;
    const cols = [48, 120, 230, 400, 470];
    const head = ['Date', 'Reference', 'Description', 'Status', 'Amount'];
    doc.font('Helvetica-Bold').fontSize(9).fill('#64748b');
    head.forEach((h, i) => doc.text(h, cols[i], y, { width: i === 4 ? 75 : cols[i + 1] - cols[i] - 6, align: i === 4 ? 'right' : 'left' }));
    y += 16;
    doc.font('Helvetica').fill('#0b1526');
    for (const t of rows) {
      if (y > doc.page.height - 70) {
        doc.addPage();
        y = 48;
      }
      const sign = t.type === 'salary_credit' ? '+' : t.type === 'beneficiary_transfer' ? '-' : '';
      doc.text(new Date(t.created_at).toISOString().slice(0, 10), cols[0], y, { width: 66 });
      doc.text(t.reference.slice(-18), cols[1], y, { width: 104 });
      doc.text(t.description, cols[2], y, { width: 164, height: 22, ellipsis: true });
      doc.text(t.status, cols[3], y, { width: 64 });
      doc.text(`${sign}${ngn(t.amount)}`, cols[4], y, { width: 75, align: 'right' });
      y += 24;
    }
    if (!rows.length) doc.text('No transactions in this period.', 48, y);
  });
}

export async function receiptPdf(ctx: Ctx, userId: string, id: string): Promise<Buffer> {
  const t = await getTransaction(ctx, userId, id);
  if (t.status !== 'success') throw notFound('Receipt');
  return pdfBuffer((doc) => {
    header(doc, 'Transaction receipt', `Reference ${t.reference}`);
    const rows: [string, string][] = [
      ['Amount', ngn(t.amount)],
      ['Fee', ngn(t.fee)],
      ['Status', 'Successful'],
      ['Type', TYPE_LABEL[t.type]],
      ['Date', new Date(t.completedAt ?? t.createdAt).toUTCString()],
      ['From', t.source],
      ['To', t.destination],
      ['Description', t.description],
      ['Split rule', t.ruleName ?? '-'],
      ['Split execution', t.executionReference ?? '-'],
      ['Provider reference', t.providerReference ?? '-'],
    ];
    let y = 170;
    for (const [k, v] of rows) {
      doc.fill('#64748b').fontSize(10).font('Helvetica').text(k, 48, y);
      doc.fill('#0b1526').font('Helvetica-Bold').text(v, 200, y, { width: 340 });
      y += 22;
    }
  });
}

export { formatMinor };
