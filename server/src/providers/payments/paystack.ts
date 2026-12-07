import { ProviderError } from '../../lib/errors.js';
import { hmacSha512, safeEqualHex, sha256 } from '../../lib/crypto.js';
import { logger } from '../../lib/logger.js';
import type { Bank, NormalizedEvent, PayInRecord, PaymentProvider, TransferStatus, VirtualAccountResult } from './port.js';

const BASE = 'https://api.paystack.co';

/**
 * Paystack adapter (test mode keys: sk_test_...). Covers bank list and
 * account resolution, transfer recipients and transfers, dedicated virtual
 * accounts, transaction initialise/verify for pay-ins, and webhooks.
 */
export class PaystackProvider implements PaymentProvider {
  readonly name = 'paystack';
  readonly simulated = false;
  private banks?: { at: number; list: Bank[] };

  constructor(private secretKey: string, private dvaBank: string) {
    if (secretKey.startsWith('sk_live_')) throw new Error('Refusing to start with a live Paystack key: PaySplit runs in test mode only.');
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${BASE}${path}`, {
        method,
        headers: { Authorization: `Bearer ${this.secretKey}`, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      // Network failure or timeout: we do not know what happened.
      throw new ProviderError(`Paystack unreachable: ${(err as Error).message}`, false);
    }
    const json = (await res.json().catch(() => ({}))) as { status?: boolean; message?: string; data?: any; code?: string };
    if (res.status >= 500 || res.status === 429) {
      throw new ProviderError(json.message ?? `Paystack error ${res.status}`, false, String(res.status));
    }
    if (!res.ok || json.status === false) {
      throw new ProviderError(json.message ?? `Paystack rejected the request (${res.status})`, true, json.code ?? String(res.status));
    }
    return json.data as T;
  }

  async listBanks(): Promise<Bank[]> {
    if (this.banks && Date.now() - this.banks.at < 6 * 3600_000) return this.banks.list;
    const data = await this.call<any[]>('GET', '/bank?country=nigeria&currency=NGN&perPage=200');
    const list = data.filter((b) => b.active !== false).map((b) => ({ code: String(b.code), name: String(b.name) }));
    this.banks = { at: Date.now(), list };
    return list;
  }

  async resolveAccount(accountNumber: string, bankCode: string) {
    const d = await this.call<{ account_name: string }>(
      'GET',
      `/bank/resolve?account_number=${encodeURIComponent(accountNumber)}&bank_code=${encodeURIComponent(bankCode)}`,
    );
    return { accountName: d.account_name };
  }

  async createRecipient(input: { name: string; accountNumber: string; bankCode: string }) {
    const d = await this.call<{ recipient_code: string }>('POST', '/transferrecipient', {
      type: 'nuban',
      name: input.name,
      account_number: input.accountNumber,
      bank_code: input.bankCode,
      currency: 'NGN',
    });
    return { recipientCode: d.recipient_code };
  }

  async provisionVirtualAccount(input: { email: string; firstName: string; lastName: string; phone?: string | null }): Promise<VirtualAccountResult> {
    const customer = await this.call<{ customer_code: string }>('POST', '/customer', {
      email: input.email,
      first_name: input.firstName,
      last_name: input.lastName,
      phone: input.phone ?? undefined,
    });
    const dva = await this.call<any>('POST', '/dedicated_account', {
      customer: customer.customer_code,
      preferred_bank: this.dvaBank,
    });
    return {
      status: dva?.account_number ? 'active' : 'pending',
      customerCode: customer.customer_code,
      accountNumber: dva?.account_number,
      accountName: dva?.account_name,
      bankName: dva?.bank?.name,
      providerAccountId: dva?.id ? String(dva.id) : undefined,
    };
  }

  async initiatePayIn(input: { reference: string; amount: number; email: string; metadata: Record<string, unknown>; callbackUrl: string }) {
    const d = await this.call<{ authorization_url: string }>('POST', '/transaction/initialize', {
      reference: input.reference,
      amount: input.amount,
      email: input.email,
      currency: 'NGN',
      callback_url: input.callbackUrl,
      metadata: input.metadata,
    });
    return { checkoutUrl: d.authorization_url };
  }

  async verifyPayIn(reference: string): Promise<PayInRecord> {
    let d: any;
    try {
      d = await this.call<any>('GET', `/transaction/verify/${encodeURIComponent(reference)}`);
    } catch (err) {
      if (err instanceof ProviderError && err.definitive && /not found/i.test(err.message)) {
        return { status: 'not_found', reference, amount: 0, currency: 'NGN' };
      }
      throw err;
    }
    const status: PayInRecord['status'] = d.status === 'success' ? 'success' : ['failed', 'abandoned', 'reversed'].includes(d.status) ? 'failed' : 'pending';
    let metadata = d.metadata;
    if (typeof metadata === 'string') {
      try {
        metadata = JSON.parse(metadata);
      } catch {
        metadata = {};
      }
    }
    return {
      status,
      reference: d.reference,
      amount: Number(d.amount),
      currency: d.currency,
      paidAt: d.paid_at ? new Date(d.paid_at) : undefined,
      metadata: metadata ?? {},
      customerCode: d.customer?.customer_code,
      receiverAccountNumber: d.authorization?.receiver_bank_account_number ?? undefined,
      payerName: d.authorization?.sender_name ?? d.authorization?.account_name ?? undefined,
    };
  }

  async transfer(input: { reference: string; amount: number; recipientCode: string; reason: string }) {
    const d = await this.call<any>('POST', '/transfer', {
      source: 'balance',
      amount: input.amount,
      recipient: input.recipientCode,
      reference: input.reference,
      reason: input.reason.slice(0, 100),
      currency: 'NGN',
    });
    const s = String(d.status);
    if (s === 'otp') {
      throw new ProviderError('Paystack requires OTP for transfers. Disable transfer OTP in the Paystack dashboard.', true, 'otp_required');
    }
    const status = s === 'success' ? 'success' : s === 'failed' ? 'failed' : 'pending';
    return { status, providerReference: d.transfer_code, failureReason: status === 'failed' ? d.reason ?? 'Transfer failed' : undefined } as const;
  }

  async verifyTransfer(reference: string): Promise<{ status: TransferStatus; failureReason?: string }> {
    try {
      const d = await this.call<any>('GET', `/transfer/verify/${encodeURIComponent(reference)}`);
      const s = String(d.status);
      const status: TransferStatus = s === 'success' ? 'success' : s === 'failed' ? 'failed' : s === 'reversed' ? 'reversed' : 'pending';
      return { status, failureReason: d.reason ?? undefined };
    } catch (err) {
      if (err instanceof ProviderError && err.definitive && /not found/i.test(err.message)) return { status: 'not_found' };
      throw err;
    }
  }

  parseWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): NormalizedEvent {
    const sig = String(headers['x-paystack-signature'] ?? '');
    if (!sig || !safeEqualHex(hmacSha512(this.secretKey, rawBody), sig)) throw new Error('invalid webhook signature');
    const evt = JSON.parse(rawBody.toString('utf8')) as { event: string; data: any };
    const d = evt.data ?? {};
    const key = `${evt.event}:${d.id ?? sha256(rawBody.toString('utf8'))}:${d.status ?? ''}`;
    switch (evt.event) {
      case 'charge.success':
        return { kind: 'payin.success', key, reference: d.reference };
      case 'transfer.success':
        return { kind: 'transfer.success', key, reference: d.reference };
      case 'transfer.failed':
        return { kind: 'transfer.failed', key, reference: d.reference, reason: d.reason ?? d.gateway_response };
      case 'transfer.reversed':
        return { kind: 'transfer.reversed', key, reference: d.reference, reason: d.reason };
      case 'dedicatedaccount.assign.success':
        return {
          kind: 'virtual_account.assigned',
          key,
          customerCode: d.customer?.customer_code,
          accountNumber: d.dedicated_account?.account_number,
          accountName: d.dedicated_account?.account_name,
          bankName: d.dedicated_account?.bank?.name,
          providerAccountId: d.dedicated_account?.id ? String(d.dedicated_account.id) : undefined,
        };
      case 'dedicatedaccount.assign.failed':
        return { kind: 'virtual_account.failed', key, customerCode: d.customer?.customer_code, reason: d.message };
      default:
        logger.debug({ event: evt.event }, 'ignoring paystack event');
        return { kind: 'ignored', key, type: evt.event };
    }
  }
}
