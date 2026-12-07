import type { Queryable } from '../db/db.js';
import { assertMinor } from '../lib/money.js';

/**
 * Double-entry ledger.
 *
 * Accounts and their normal balance:
 *   sys:provider_clearing    debit   money held for us at the payment provider (asset)
 *   sys:transfers_in_flight  credit  payouts submitted but not yet settled (liability)
 *   user:<id>:salary         credit  what we owe the user in their salary account
 *   wallet:<id>              credit  what we owe the user in a wallet
 *
 * Movements (every one balanced; the DB rejects an unbalanced entry):
 *   salary received          Dr clearing           Cr salary
 *   wallet allocation        Dr salary             Cr wallet
 *   wallet -> salary         Dr wallet             Cr salary
 *   transfer submitted       Dr salary             Cr in_flight     (funds held)
 *   transfer settled         Dr in_flight          Cr clearing      (money left)
 *   transfer failed          Dr in_flight          Cr salary        (hold released)
 *   transfer reversed        Dr clearing           Cr salary        (money came back)
 *
 * Balances are always derived from journal lines; nothing is updated in place.
 */

export const SYS = { clearing: 'sys:provider_clearing', inFlight: 'sys:transfers_in_flight' } as const;

export interface Line {
  account: string; // account id
  direction: 'debit' | 'credit';
  amount: number;
}

export async function accountId(q: Queryable, code: string): Promise<string> {
  const { rows } = await q.query<{ id: string }>('SELECT id FROM ledger_accounts WHERE code = $1', [code]);
  if (!rows[0]) throw new Error(`ledger account ${code} not found`);
  return rows[0].id;
}

export async function createAccount(q: Queryable, input: { code: string; userId: string; kind: 'salary' | 'wallet' }): Promise<string> {
  const { rows } = await q.query<{ id: string }>(
    `INSERT INTO ledger_accounts (code, user_id, kind, normal_balance) VALUES ($1, $2, $3, 'credit') RETURNING id`,
    [input.code, input.userId, input.kind],
  );
  return rows[0].id;
}

export async function post(q: Queryable, entry: { transactionId: string | null; kind: string; memo: string; lines: Line[] }): Promise<string> {
  let dr = 0;
  let cr = 0;
  for (const l of entry.lines) {
    assertMinor(l.amount);
    if (l.amount === 0) throw new Error('zero-amount ledger line');
    if (l.direction === 'debit') dr += l.amount;
    else cr += l.amount;
  }
  if (dr !== cr) throw new Error(`unbalanced entry ${entry.kind}: ${dr} != ${cr}`);
  const { rows } = await q.query<{ id: string }>(
    'INSERT INTO journal_entries (transaction_id, kind, memo) VALUES ($1, $2, $3) RETURNING id',
    [entry.transactionId, entry.kind, entry.memo],
  );
  for (const l of entry.lines) {
    await q.query('INSERT INTO journal_lines (entry_id, account_id, direction, amount) VALUES ($1, $2, $3, $4)', [rows[0].id, l.account, l.direction, l.amount]);
  }
  return rows[0].id;
}

/** Two-line transfer between accounts: debit `from`, credit `to`. */
export function move(q: Queryable, transactionId: string | null, kind: string, memo: string, from: string, to: string, amount: number) {
  return post(q, {
    transactionId,
    kind,
    memo,
    lines: [
      { account: from, direction: 'debit', amount },
      { account: to, direction: 'credit', amount },
    ],
  });
}

/** Balance in the account's normal direction. */
export async function balanceOf(q: Queryable, account: string): Promise<number> {
  const { rows } = await q.query<{ normal_balance: string; d: number; c: number }>(
    `SELECT a.normal_balance,
            COALESCE(SUM(l.amount) FILTER (WHERE l.direction = 'debit'), 0)::bigint AS d,
            COALESCE(SUM(l.amount) FILTER (WHERE l.direction = 'credit'), 0)::bigint AS c
       FROM ledger_accounts a LEFT JOIN journal_lines l ON l.account_id = a.id
      WHERE a.id = $1 GROUP BY a.id`,
    [account],
  );
  const r = rows[0];
  if (!r) throw new Error('ledger account not found');
  return r.normal_balance === 'credit' ? r.c - r.d : r.d - r.c;
}

/** Balances for many accounts at once, keyed by account id. */
export async function balancesOf(q: Queryable, accounts: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!accounts.length) return out;
  const { rows } = await q.query<{ id: string; normal_balance: string; d: number; c: number }>(
    `SELECT a.id, a.normal_balance,
            COALESCE(SUM(l.amount) FILTER (WHERE l.direction = 'debit'), 0)::bigint AS d,
            COALESCE(SUM(l.amount) FILTER (WHERE l.direction = 'credit'), 0)::bigint AS c
       FROM ledger_accounts a LEFT JOIN journal_lines l ON l.account_id = a.id
      WHERE a.id = ANY($1::uuid[]) GROUP BY a.id`,
    [accounts],
  );
  for (const r of rows) out.set(r.id, r.normal_balance === 'credit' ? r.c - r.d : r.d - r.c);
  return out;
}

/** Whole-ledger trial balance: total debits must equal total credits. */
export async function trialBalance(q: Queryable): Promise<{ debits: number; credits: number }> {
  const { rows } = await q.query<{ d: number; c: number }>(
    `SELECT COALESCE(SUM(amount) FILTER (WHERE direction='debit'),0)::bigint AS d,
            COALESCE(SUM(amount) FILTER (WHERE direction='credit'),0)::bigint AS c FROM journal_lines`,
  );
  return { debits: rows[0].d, credits: rows[0].c };
}
