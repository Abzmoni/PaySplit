import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createTestEnv, post, ORIGIN } from './helpers.js';
import { reference } from '../src/lib/crypto.js';
import { handlePaymentEvent } from '../src/services/webhooks.js';
import { runReconciliation } from '../src/services/reconciliation.js';
import { trialBalance } from '../src/services/ledger.js';

const NGN = (n: number) => n * 100;

describe('PaySplit end to end', () => {
  let env: Awaited<ReturnType<typeof createTestEnv>>;
  let ada: Awaited<ReturnType<typeof env.signUp>>['agent'];
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    env = await createTestEnv();
    ({ agent: ada } = await env.signUp({ email: 'ada@example.com', kyc: true }));
  });

  async function salaryAccount() {
    return (await ada.get('/api/salary-account').expect(200)).body;
  }

  it('provisions a salary account only after KYC approval', async () => {
    const acct = await salaryAccount();
    expect(acct.status).toBe('active');
    expect(acct.accountNumber).toMatch(/^\d{10}$/);
    expect(acct.balance).toBe(0);
  });

  it('sets up wallets, beneficiaries and the brief example rules', async () => {
    ids.savings = (await post(ada, '/api/wallets', { name: 'Savings', category: 'savings', targetAmount: NGN(1_000_000) }).expect(201)).body.id;
    ids.mum = (await post(ada, '/api/beneficiaries', { name: 'Mum', category: 'family', bankCode: '058', accountNumber: '1234567890' }).expect(201)).body.id;
    ids.bro = (await post(ada, '/api/beneficiaries', { name: 'Brother', category: 'family', bankCode: '044', accountNumber: '2234567890' }).expect(201)).body.id;
    ids.church = (await post(ada, '/api/beneficiaries', { name: 'Church', category: 'other', bankCode: '057', accountNumber: '3234567890' }).expect(201)).body.id;

    await post(ada, '/api/rules', { name: 'Tithe', destinationType: 'beneficiary', destinationId: ids.church, method: 'percentage', percentBp: 1000, priority: 1, activate: true }).expect(201);
    await post(ada, '/api/rules', { name: 'Mum', destinationType: 'beneficiary', destinationId: ids.mum, method: 'fixed', fixedAmount: NGN(100_000), priority: 2, activate: true }).expect(201);
    await post(ada, '/api/rules', { name: 'Brother', destinationType: 'beneficiary', destinationId: ids.bro, method: 'fixed', fixedAmount: NGN(50_000), priority: 3, activate: true }).expect(201);
    await post(ada, '/api/rules', { name: 'Save', destinationType: 'wallet', destinationId: ids.savings, method: 'fixed', fixedAmount: NGN(200_000), priority: 4, activate: true }).expect(201);

    // One rule per destination.
    const dup = await post(ada, '/api/rules', { name: 'Again', destinationType: 'wallet', destinationId: ids.savings, method: 'fixed', fixedAmount: 100, priority: 5 }).expect(409);
    expect(dup.body.error.code).toBe('rule_exists');

    // Over-allocation is rejected.
    const w2 = (await post(ada, '/api/wallets', { name: 'Fun', category: 'other' }).expect(201)).body.id;
    const over = await post(ada, '/api/rules', { name: 'Too much', destinationType: 'wallet', destinationId: w2, method: 'percentage', percentBp: 9500, priority: 9, activate: true }).expect(422);
    expect(over.body.error.code).toBe('over_allocation');

    const preview = await post(ada, '/api/rules/preview', { amount: NGN(600_000) }).expect(200);
    expect(preview.body.totalAllocated).toBe(NGN(410_000));
    expect(preview.body.remaining).toBe(NGN(190_000));
  });

  it('splits an incoming salary automatically and exactly once', async () => {
    await post(ada, '/api/dev/simulate-salary', { amount: NGN(600_000) }).expect(202);
    await env.settle();

    const list = (await ada.get('/api/splits').expect(200)).body;
    expect(list.total).toBe(1);
    const exec = (await ada.get(`/api/splits/${list.items[0].id}`).expect(200)).body;
    expect(exec.status).toBe('successful');
    expect(exec.trigger).toBe('automatic');
    expect(exec.allocations.map((a: any) => [a.ruleName, a.allocated, a.status])).toEqual([
      ['Tithe', NGN(60_000), 'success'],
      ['Mum', NGN(100_000), 'success'],
      ['Brother', NGN(50_000), 'success'],
      ['Save', NGN(200_000), 'success'],
    ]);
    expect(exec.remaining).toBe(NGN(190_000));

    expect((await salaryAccount()).balance).toBe(NGN(190_000));
    const wallet = (await ada.get(`/api/wallets/${ids.savings}`).expect(200)).body;
    expect(wallet.balance).toBe(NGN(200_000));
    expect(wallet.targetProgress).toBeCloseTo(0.2);
  });

  it('ignores duplicate provider webhooks and duplicate pay-in references', async () => {
    const receipts = await env.db.query<any>('SELECT provider_reference FROM salary_receipts');
    const ref = receipts.rows[0].provider_reference;
    const again = await handlePaymentEvent(env.ctx, { kind: 'payin.success', key: `sim-payin:${ref}`, reference: ref }, {});
    expect(again).toBe('duplicate');
    await handlePaymentEvent(env.ctx, { kind: 'payin.success', key: `different-delivery-id`, reference: ref }, {});
    await env.settle();
    const count = await env.db.query<any>('SELECT COUNT(*)::int AS n FROM salary_receipts');
    expect(count.rows[0].n).toBe(1);
    expect((await ada.get('/api/splits').expect(200)).body.total).toBe(1);
    expect((await salaryAccount()).balance).toBe(NGN(190_000));
  });

  it('never auto-splits twice in one pay cycle; Run Now handles the extra payment once', async () => {
    await post(ada, '/api/dev/simulate-salary', { amount: NGN(100_000) }).expect(202);
    await env.settle();
    expect((await ada.get('/api/splits').expect(200)).body.total).toBe(1);

    const preview = (await ada.get('/api/splits/run-now').expect(200)).body;
    expect(preview.eligible).toBe(true);
    expect(preview.receipt.amount).toBe(NGN(100_000));
    // 10% of 100k = 10k fits; Mum 100k does not fit in the remaining 90k → skipped; Brother 50k fits; Save 200k skipped.
    expect(preview.plan.allocations.map((a: any) => a.outcome)).toEqual(['allocate', 'skip', 'allocate', 'skip']);

    const key = 'run-now-test-1';
    const first = await post(ada, '/api/splits/run-now', { receiptId: preview.receipt.id }, { 'Idempotency-Key': key }).expect(201);
    const replay = await post(ada, '/api/splits/run-now', { receiptId: preview.receipt.id }, { 'Idempotency-Key': key }).expect(201);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body.executionId).toBe(first.body.executionId);
    const again = await post(ada, '/api/splits/run-now', { receiptId: preview.receipt.id }, { 'Idempotency-Key': 'run-now-test-2' }).expect(409);
    expect(again.body.error.code).toBe('already_split');

    await env.settle();
    const exec = (await ada.get(`/api/splits/${first.body.executionId}`).expect(200)).body;
    expect(exec.trigger).toBe('manual');
    expect(exec.status).toBe('partially_completed');
    const skipped = exec.allocations.find((a: any) => a.ruleName === 'Mum');
    expect(skipped).toMatchObject({ status: 'skipped', skipReason: 'insufficient_funds', requested: NGN(100_000), availableBefore: NGN(90_000) });
    expect((await salaryAccount()).balance).toBe(NGN(190_000) + NGN(40_000));
  });

  it('releases held funds when a transfer definitively fails, and never pays twice on timeouts', async () => {
    // Fresh user so cycle rules apply cleanly.
    const { agent: bo } = await env.signUp({ email: 'bo@example.com', kyc: true, firstName: 'Bo' });
    const fail = (await post(bo, '/api/beneficiaries', { name: 'Closed account', category: 'other', bankCode: '058', accountNumber: '1110000000' }).expect(201)).body.id;
    const slow = (await post(bo, '/api/beneficiaries', { name: 'Slow bank', category: 'other', bankCode: '044', accountNumber: '1115555555' }).expect(201)).body.id;
    const async = (await post(bo, '/api/beneficiaries', { name: 'Async bank', category: 'other', bankCode: '057', accountNumber: '1119999999' }).expect(201)).body.id;
    await post(bo, '/api/rules', { name: 'F', destinationType: 'beneficiary', destinationId: fail, method: 'fixed', fixedAmount: NGN(10_000), priority: 1, activate: true }).expect(201);
    await post(bo, '/api/rules', { name: 'S', destinationType: 'beneficiary', destinationId: slow, method: 'fixed', fixedAmount: NGN(20_000), priority: 2, activate: true }).expect(201);
    await post(bo, '/api/rules', { name: 'A', destinationType: 'beneficiary', destinationId: async, method: 'fixed', fixedAmount: NGN(30_000), priority: 3, activate: true }).expect(201);

    await post(bo, '/api/dev/simulate-salary', { amount: NGN(100_000) }).expect(202);
    await env.settle();
    // The 5555 transfer timed out: it is retrying, its funds still held.
    let txs = (await bo.get('/api/transactions?type=beneficiary_transfer').expect(200)).body.items;
    const byDest = (d: string) => txs.find((t: any) => t.destination === d);
    expect(byDest('Closed account').status).toBe('failed');
    expect(byDest('Slow bank').status).toBe('retrying');

    // Time passes: the retry verifies first, finds the transfer was made, and does not resend.
    env.advance(3 * 3600_000);
    await env.settle();
    await new Promise((r) => setTimeout(r, 30)); // async webhook for the 9999 transfer
    await env.settle();
    txs = (await bo.get('/api/transactions?type=beneficiary_transfer').expect(200)).body.items;
    expect(byDest('Slow bank').status).toBe('success');
    expect(byDest('Async bank').status).toBe('success');

    const sent = await env.db.query<any>(`SELECT attempts FROM transactions WHERE destination_label = 'Slow bank'`);
    expect(sent.rows[0].attempts).toBe(2); // one timed-out send + one verify, no second payout

    const execs = (await bo.get('/api/splits').expect(200)).body.items;
    expect(execs[0].status).toBe('partially_completed');
    const acct = (await bo.get('/api/salary-account').expect(200)).body;
    expect(acct.balance).toBe(NGN(100_000) - NGN(20_000) - NGN(30_000)); // failed 10k returned
    const notes = (await bo.get('/api/notifications').expect(200)).body.items.map((n: any) => n.type);
    expect(notes).toContain('transfer_failed');
    expect(notes).toContain('transfer_retrying');
  });

  it('applies out-of-order and duplicate transfer events safely', async () => {
    const t = (await env.db.query<any>(`SELECT reference FROM transactions WHERE destination_label = 'Mum' AND status = 'success' LIMIT 1`)).rows[0];
    // A stale "failed" after success is treated as a reversal; then a duplicate reversal is a no-op.
    await handlePaymentEvent(env.ctx, { kind: 'transfer.reversed', key: 'rev-1', reference: t.reference, reason: 'Bank reversal' }, {});
    await handlePaymentEvent(env.ctx, { kind: 'transfer.reversed', key: 'rev-2', reference: t.reference }, {});
    await handlePaymentEvent(env.ctx, { kind: 'transfer.success', key: 'late-ok', reference: t.reference }, {});
    const row = (await env.db.query<any>(`SELECT status FROM transactions WHERE reference = $1`, [t.reference])).rows[0];
    expect(row.status).toBe('reversed');
    expect((await salaryAccount()).balance).toBe(NGN(230_000) + NGN(100_000));
  });

  it('keeps the ledger balanced, append-only and reconciled', async () => {
    const tb = await trialBalance(env.db);
    expect(tb.debits).toBe(tb.credits);
    await expect(env.db.query(`UPDATE journal_lines SET amount = amount + 1`)).rejects.toThrow(/append-only/);
    await expect(
      env.db.tx(async (q) => {
        const e = await q.query<{ id: string }>(`INSERT INTO journal_entries (kind, memo) VALUES ('bad','bad') RETURNING id`);
        const a = await q.query<{ id: string }>(`SELECT id FROM ledger_accounts LIMIT 1`);
        await q.query(`INSERT INTO journal_lines (entry_id, account_id, direction, amount) VALUES ($1,$2,'debit',100)`, [e.rows[0].id, a.rows[0].id]);
      }),
    ).rejects.toThrow(/unbalanced/);
    const rec = await runReconciliation(env.ctx);
    expect(rec.checks.filter((c) => !c.ok)).toEqual([]);
  });

  it('enforces authorization between users and KYC gating', async () => {
    const { agent: eve } = await env.signUp({ email: 'eve@example.com' }); // no KYC
    await eve.get(`/api/wallets/${ids.savings}`).expect(404);
    await eve.get(`/api/beneficiaries/${ids.mum}`).expect(404);
    const w = (await post(eve, '/api/wallets', { name: 'Mine', category: 'savings' }).expect(201)).body.id;
    // Drafts are allowed before KYC; activation is not.
    const draft = await post(eve, '/api/rules', { name: 'Draft', destinationType: 'wallet', destinationId: w, method: 'fixed', fixedAmount: 1000, priority: 1 }).expect(201);
    const act = await post(eve, `/api/rules/${draft.body.id}/activate`).expect(403);
    expect(act.body.error.code).toBe('kyc_required');
    await post(eve, `/api/wallets/${w}/move-to-salary`, { amount: 100 }, { 'Idempotency-Key': 'x1' }).expect(403);
    // No cross-origin state changes.
    await eve.post('/api/wallets').set('Origin', 'https://evil.example').send({ name: 'x', category: 'other' }).expect(403);
    // Unauthenticated.
    await request(env.app).get('/api/dashboard').expect(401);
  });

  it('moves wallet money back to salary without double-spending on retries', async () => {
    const before = (await salaryAccount()).balance;
    const key = 'move-1';
    await post(ada, `/api/wallets/${ids.savings}/move-to-salary`, { amount: NGN(50_000) }, { 'Idempotency-Key': key }).expect(201);
    await post(ada, `/api/wallets/${ids.savings}/move-to-salary`, { amount: NGN(50_000) }, { 'Idempotency-Key': key }).expect(201);
    expect((await salaryAccount()).balance).toBe(before + NGN(50_000));
    const tooMuch = await post(ada, `/api/wallets/${ids.savings}/move-to-salary`, { amount: NGN(10_000_000) }, { 'Idempotency-Key': 'move-2' }).expect(422);
    expect(tooMuch.body.error.code).toBe('insufficient_funds');
  });

  it('produces statements that reconcile with transactions, and receipts', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const csv = await ada.get(`/api/statements.csv?from=2026-01-01&to=${today}`).expect(200);
    expect(csv.text).toContain('Salary received');
    expect(csv.text).toContain('"700000.00"'); // 600k + 100k received
    const pdf = await ada.get(`/api/statements.pdf?from=2026-01-01&to=${today}`).expect(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    const tx = (await ada.get('/api/transactions?status=success&type=wallet_allocation').expect(200)).body.items[0];
    await ada.get(`/api/transactions/${tx.id}/receipt.pdf`).expect(200);
  });

  it('does not reveal whether an email is registered and locks out brute force', async () => {
    const r = await request(env.app).post('/api/auth/register').set('Origin', ORIGIN).send({ firstName: 'X', lastName: 'Y', email: 'ada@example.com', password: 'Str0ngPassw0rd!', confirmPassword: 'Str0ngPassw0rd!' });
    expect(r.status).toBe(202);
    for (let i = 0; i < 5; i++) await request(env.app).post('/api/auth/login').set('Origin', ORIGIN).send({ email: 'eve@example.com', password: 'wrong' }).expect(401);
    const locked = await request(env.app).post('/api/auth/login').set('Origin', ORIGIN).send({ email: 'eve@example.com', password: 'Str0ngPassw0rd!' });
    expect(locked.status).toBe(429);
  });

  it('admin: only eligible users can receive a test pay-in, which runs the same split logic', async () => {
    process.env.ADMIN_EMAIL = '';
    const { hashPassword } = await import('../src/lib/crypto.js');
    await env.db.query(`INSERT INTO users (email, first_name, last_name, password_hash, role, email_verified_at, kyc_status) VALUES ('admin@paysplit.test','Ad','Min',$1,'admin',now(),'not_applicable')`, [
      await hashPassword('AdminPassw0rd!'),
    ]);
    env.advance(40 * 86400_000); // next pay cycle for Bo (before login: sessions expire after 12h)
    const admin = request.agent(env.app);
    // Admins cannot use the customer login, and customers cannot use admin routes.
    await post(admin, '/api/auth/login', { email: 'admin@paysplit.test', password: 'AdminPassw0rd!' }).expect(401);
    await ada.get('/api/admin/overview').expect(401);
    await post(admin, '/api/admin/auth/login', { email: 'admin@paysplit.test', password: 'AdminPassw0rd!' }).expect(200);

    const users = (await admin.get('/api/admin/users').expect(200)).body.items;
    const eve = users.find((u: any) => u.email === 'eve@example.com');
    const bo = users.find((u: any) => u.email === 'bo@example.com');
    expect(eve.payInEligible).toBe(false);
    await post(admin, '/api/admin/payins', { userId: eve.id, amount: NGN(1000) }, { 'Idempotency-Key': 'p0' }).expect(422);

    const res = await post(admin, '/api/admin/payins', { userId: bo.id, amount: NGN(100_000) }, { 'Idempotency-Key': 'p1' }).expect(201);
    await env.settle();
    const payin = (await admin.get(`/api/admin/payins/${res.body.reference}`).expect(200)).body;
    expect(payin.status).toBe('confirmed');
    expect(payin.execution).toBeTruthy();
    expect(payin.execution.allocations.length).toBe(3);
    expect(payin.execution.trigger).toBe('admin');

    // A second test pay-in in the same cycle still splits: admin pay-ins don't use up the automatic split.
    const res2 = await post(admin, '/api/admin/payins', { userId: bo.id, amount: NGN(100_000) }, { 'Idempotency-Key': 'p2' }).expect(201);
    await env.settle();
    const payin2 = (await admin.get(`/api/admin/payins/${res2.body.reference}`).expect(200)).body;
    expect(payin2.execution?.trigger).toBe('admin');
    const overview = (await admin.get('/api/admin/overview').expect(200)).body;
    expect(overview.verified).toBe(2);
    expect(overview.unverified).toBe(1);
    const audit = (await admin.get('/api/admin/audit?action=admin.').expect(200)).body.items.map((a: any) => a.action);
    expect(audit).toContain('admin.payin_initiated');
    void reference;
  });
});
