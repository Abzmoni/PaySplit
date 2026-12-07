import type { Queryable } from '../db/db.js';
import type { Ctx } from '../context.js';
import { config } from '../lib/config.js';
import { logger } from '../lib/logger.js';
import { enqueue } from './jobs.js';

/**
 * In-app notifications plus transactional email. Both are written in the same
 * DB transaction as the event that caused them; email is sent later by the
 * worker. `dedupeKey` guarantees a user is told about an event once.
 *
 * `pref` names the optional preference that can silence the email; security
 * and money-failure notices are mandatory and ignore preferences.
 */
export type EmailPref = 'email_salary_received' | 'email_split_summary' | 'email_receipts' | 'email_reminders';

export interface NotifyInput {
  userId: string;
  type: string;
  severity?: 'info' | 'success' | 'warning' | 'error';
  title: string;
  body: string;
  link?: string;
  dedupeKey?: string;
  email?: { subject: string; pref?: EmailPref; extraHtml?: string };
}

export async function notify(q: Queryable, n: NotifyInput): Promise<void> {
  const { rows } = await q.query<{ id: string }>(
    `INSERT INTO notifications (user_id, type, severity, title, body, link, dedupe_key, email_status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'none') ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
    [n.userId, n.type, n.severity ?? 'info', n.title, n.body, n.link ?? null, n.dedupeKey ?? null],
  );
  const id = rows[0]?.id;
  if (!id || !n.email) return; // duplicate event, or in-app only

  const prefs = await q.query<{ notification_prefs: Record<string, boolean> }>('SELECT notification_prefs FROM users WHERE id = $1', [n.userId]);
  if (n.email.pref && prefs.rows[0]?.notification_prefs?.[n.email.pref] === false) {
    await q.query(`UPDATE notifications SET email_status = 'skipped' WHERE id = $1`, [id]);
    return;
  }
  await q.query(`UPDATE notifications SET email_status = 'queued' WHERE id = $1`, [id]);
  await enqueue(q, 'send_email', { notificationId: id, subject: n.email.subject, extraHtml: n.email.extraHtml ?? '' }, { dedupeKey: `email:${id}` });
}

/** Emails that are not tied to an in-app notification (verification, reset links). */
export async function enqueueDirectEmail(q: Queryable, to: { email: string; name: string }, subject: string, bodyHtml: string, bodyText: string) {
  await enqueue(q, 'send_email', { direct: { to, subject, bodyHtml, bodyText } });
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function layout(title: string, bodyHtml: string): string {
  return `<!doctype html><html><body style="margin:0;background:#f4f6f9;font-family:Inter,Segoe UI,Arial,sans-serif;color:#0b1526">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 12px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:14px;overflow:hidden;border:1px solid #e4e8ef">
<tr><td style="background:#0b1b2e;padding:20px 28px;color:#fff;font-size:18px;font-weight:700">PaySplit</td></tr>
<tr><td style="padding:28px"><h1 style="font-size:20px;margin:0 0 12px">${esc(title)}</h1>${bodyHtml}</td></tr>
<tr><td style="padding:16px 28px;background:#f8fafc;color:#64748b;font-size:12px">You are receiving this because you have a PaySplit account. Sandbox environment: no real money moves.</td></tr>
</table></td></tr></table></body></html>`;
}

export const button = (href: string, label: string) =>
  `<p style="margin:24px 0"><a href="${esc(href)}" style="background:#1d8fe8;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:600">${esc(label)}</a></p>`;

/** Worker handler for send_email jobs. */
export async function sendEmailJob(ctx: Ctx, payload: any): Promise<void> {
  if (payload.direct) {
    const d = payload.direct;
    await ctx.email.send({ to: d.to, subject: d.subject, html: layout(d.subject, d.bodyHtml), text: d.bodyText });
    return;
  }
  const { rows } = await ctx.db.query<any>(
    `SELECT n.*, u.email, u.first_name FROM notifications n JOIN users u ON u.id = n.user_id WHERE n.id = $1`,
    [payload.notificationId],
  );
  const n = rows[0];
  if (!n) return;
  const link = n.link ? `${config.APP_URL}${n.link}` : config.APP_URL;
  const html = layout(
    n.title,
    `<p style="line-height:1.6;margin:0 0 8px">Hi ${esc(n.first_name)},</p><p style="line-height:1.6">${esc(n.body)}</p>${payload.extraHtml ?? ''}${button(link, 'Open PaySplit')}`,
  );
  try {
    await ctx.email.send({ to: { email: n.email, name: n.first_name }, subject: payload.subject, html, text: `${n.title}\n\n${n.body}\n\n${link}` });
    await ctx.db.query(`UPDATE notifications SET email_status = 'sent' WHERE id = $1`, [n.id]);
  } catch (err) {
    logger.warn({ err: (err as Error).message, notificationId: n.id }, 'email send failed');
    await ctx.db.query(`UPDATE notifications SET email_status = 'failed' WHERE id = $1`, [n.id]);
    throw err; // let the job retry
  }
}
