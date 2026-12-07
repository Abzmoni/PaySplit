import { config } from '../../lib/config.js';
import { logger } from '../../lib/logger.js';

export interface EmailMessage {
  to: { email: string; name?: string };
  subject: string;
  html: string;
  text: string;
}

export interface EmailProvider {
  readonly name: string;
  send(msg: EmailMessage): Promise<{ id?: string }>;
}

/** Brevo transactional email (free tier: 300 emails/day, any recipient after sender verification). */
export class BrevoEmailProvider implements EmailProvider {
  readonly name = 'brevo';
  constructor(private apiKey: string) {}

  async send(msg: EmailMessage) {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': this.apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        sender: { name: config.EMAIL_FROM_NAME, email: config.EMAIL_FROM_ADDRESS },
        to: [{ email: msg.to.email, name: msg.to.name }],
        subject: msg.subject,
        htmlContent: msg.html,
        textContent: msg.text,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json().catch(() => ({}))) as { messageId?: string; message?: string };
    if (!res.ok) throw new Error(`Brevo rejected email (${res.status}): ${json.message ?? 'unknown error'}`);
    return { id: json.messageId };
  }
}

/**
 * Development outbox: keeps the last messages in memory so the dev-only
 * /api/dev/outbox endpoint can show verification links without an email provider.
 */
export class OutboxEmailProvider implements EmailProvider {
  readonly name = 'outbox';
  readonly messages: (EmailMessage & { at: Date })[] = [];
  async send(msg: EmailMessage) {
    this.messages.unshift({ ...msg, at: new Date() });
    this.messages.length = Math.min(this.messages.length, 50);
    logger.info({ subject: msg.subject }, 'email captured in dev outbox');
    return {};
  }
}
