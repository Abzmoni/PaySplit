import type { Queryable } from '../db/db.js';

export interface Actor {
  id: string | null;
  role: 'user' | 'admin' | 'system';
  ip?: string;
}

export const SYSTEM: Actor = { id: null, role: 'system' };

/** Append-only audit trail of sensitive actions. Never put PII in metadata. */
export async function audit(
  q: Queryable,
  actor: Actor,
  action: string,
  target?: { type: string; id: string },
  metadata: Record<string, unknown> = {},
): Promise<void> {
  await q.query(
    'INSERT INTO audit_logs (actor_id, actor_role, action, target_type, target_id, metadata, ip) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [actor.id, actor.role, action, target?.type ?? null, target?.id ?? null, JSON.stringify(metadata), actor.ip ?? null],
  );
}
