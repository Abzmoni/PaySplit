import type { Ctx } from '../context.js';
import { logger } from '../lib/logger.js';
import type { NormalizedEvent } from '../providers/payments/port.js';
import { confirmPayIn } from './payins.js';
import { onVirtualAccountAssigned, onVirtualAccountFailed } from './salaryAccount.js';
import { applyTransferOutcome } from './transfers.js';

/**
 * Store-then-process. The event is recorded once (unique provider+key), so
 * duplicate deliveries are acknowledged without reprocessing. Processing is
 * itself idempotent, so a crash between store and process is recovered by
 * the provider's redelivery.
 */
export async function handlePaymentEvent(ctx: Ctx, event: NormalizedEvent, rawForAudit: unknown): Promise<'processed' | 'duplicate'> {
  const ins = await ctx.db.query<{ id: string; processed_at: Date | null }>(
    `INSERT INTO webhook_events (provider, event_key, event_type, payload) VALUES ($1,$2,$3,$4)
     ON CONFLICT (provider, event_key) DO UPDATE SET event_type = EXCLUDED.event_type
     RETURNING id, processed_at`,
    [ctx.payments.name, event.key, event.kind, JSON.stringify(scrub(rawForAudit))],
  );
  const row = ins.rows[0];
  if (row.processed_at) return 'duplicate';

  try {
    switch (event.kind) {
      case 'payin.success':
        // Never trust the webhook body for money: confirm with the provider.
        await confirmPayIn(ctx, event.reference);
        break;
      case 'transfer.success':
        await applyTransferOutcome(ctx, event.reference, 'success', undefined, 'webhook');
        break;
      case 'transfer.failed':
        await applyTransferOutcome(ctx, event.reference, 'failed', event.reason, 'webhook');
        break;
      case 'transfer.reversed':
        await applyTransferOutcome(ctx, event.reference, 'reversed', event.reason, 'webhook');
        break;
      case 'virtual_account.assigned':
        await onVirtualAccountAssigned(ctx, event);
        break;
      case 'virtual_account.failed':
        await onVirtualAccountFailed(ctx, event);
        break;
      default:
        break;
    }
    await ctx.db.query('UPDATE webhook_events SET processed_at = now(), error = NULL WHERE id = $1', [row.id]);
    return 'processed';
  } catch (err) {
    await ctx.db.query('UPDATE webhook_events SET error = $2 WHERE id = $1', [row.id, (err as Error).message.slice(0, 500)]);
    logger.error({ err: (err as Error).message, kind: event.kind }, 'webhook processing failed');
    throw err; // non-2xx so the provider redelivers
  }
}

/** Keep only non-sensitive fields of provider payloads. */
function scrub(raw: any): unknown {
  if (!raw || typeof raw !== 'object') return {};
  const d = raw.data ?? {};
  return {
    event: raw.event,
    data: {
      id: d.id,
      reference: d.reference,
      status: d.status,
      amount: d.amount,
      currency: d.currency,
      channel: d.channel,
      transfer_code: d.transfer_code,
    },
  };
}
