import { mkdirSync } from 'node:fs';
import pg from 'pg';
import { migrations } from './migrations.js';
import { logger } from '../lib/logger.js';

export interface QueryResult<T> {
  rows: T[];
  rowCount: number;
}

/** Anything that can run SQL: the pool or a transaction handle. */
export interface Queryable {
  query<T = any>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
}

export interface Db extends Queryable {
  /** Run a multi-statement script (migrations only). */
  exec(sql: string): Promise<void>;
  /** Run fn inside a single transaction. Rolls back on throw. */
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  readonly kind: 'postgres' | 'pglite';
}

// BIGINT (20) and NUMERIC (1700) arrive as strings from Postgres. Money is
// stored in kobo; Number is exact up to 2^53 kobo (~90 trillion naira), which
// is far beyond any single balance here, so we parse to Number and assert.
function parseInt8(v: string): number {
  const n = Number(v);
  if (Math.abs(n) > Number.MAX_SAFE_INTEGER) throw new Error(`integer ${v} exceeds safe range`);
  return n;
}

async function createPostgres(url: string): Promise<Db> {
  pg.types.setTypeParser(20, parseInt8);
  pg.types.setTypeParser(1700, parseInt8);
  const ssl = /sslmode=require|neon\.tech|render\.com/.test(url) ? { rejectUnauthorized: false } : undefined;
  const pool = new pg.Pool({ connectionString: url, max: 10, ssl });
  pool.on('error', (err) => logger.error({ err }, 'postgres pool error'));
  return {
    kind: 'postgres',
    async query(sql, params) {
      const r = await pool.query(sql, params as any[]);
      return { rows: r.rows, rowCount: r.rowCount ?? 0 };
    },
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const q: Queryable = {
          async query(sql, params) {
            const r = await client.query(sql, params as any[]);
            return { rows: r.rows, rowCount: r.rowCount ?? 0 };
          },
        };
        const result = await fn(q);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    async exec(sql) {
      await pool.query(sql);
    },
    close: () => pool.end(),
  };
}

async function createPglite(dataDir?: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  if (dataDir && !dataDir.startsWith('memory')) mkdirSync(dataDir, { recursive: true });
  const db = new PGlite(dataDir, { parsers: { 20: parseInt8, 1700: parseInt8 } as any });
  await db.waitReady;
  // PGlite is a single connection; serialise transactions so they never interleave.
  let chain: Promise<unknown> = Promise.resolve();
  const wrap = (r: any) => ({ rows: r.rows, rowCount: r.affectedRows ?? r.rows.length });
  return {
    kind: 'pglite',
    async query(sql, params) {
      await chain.catch(() => {});
      return wrap(await db.query(sql, params as any[]));
    },
    tx(fn) {
      const run = chain.catch(() => {}).then(() =>
        db.transaction(async (t) => fn({ query: async (sql, params) => wrap(await t.query(sql, params as any[])) })),
      );
      chain = run;
      return run as any;
    },
    async exec(sql) {
      await chain.catch(() => {});
      await db.exec(sql);
    },
    close: () => db.close(),
  };
}

export async function migrate(db: Db): Promise<void> {
  await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  const { rows } = await db.query<{ id: string }>('SELECT id FROM schema_migrations');
  const applied = new Set(rows.map((r) => r.id));
  for (const m of migrations) {
    if (applied.has(m.id)) continue;
    // Scripts are self-contained; wrap each in its own transaction.
    await db.exec(`BEGIN;
${m.sql}
INSERT INTO schema_migrations (id) VALUES ('${m.id}');
COMMIT;`);
    logger.info({ migration: m.id }, 'migration applied');
  }
}

/**
 * DATABASE_URL set → real Postgres (Neon in production).
 * Otherwise → embedded PGlite (same Postgres engine compiled to WASM), so
 * local dev and tests need no database server. PGLITE_DIR=memory for tests.
 */
export async function createDb(opts: { url?: string; pgliteDir?: string } = {}): Promise<Db> {
  const db = opts.url ? await createPostgres(opts.url) : await createPglite(opts.pgliteDir === 'memory' ? undefined : opts.pgliteDir);
  await migrate(db);
  return db;
}
