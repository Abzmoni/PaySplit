import { randomBytes } from 'node:crypto';
import { ProviderError } from '../../lib/errors.js';
import type { Bank, NormalizedEvent, PayInRecord, PaymentProvider, TransferStatus, VirtualAccountResult } from './port.js';

/**
 * In-process payment simulator for local development and automated tests,
 * used only when no PAYSTACK_SECRET_KEY is configured. Deployed environments
 * run against the real Paystack sandbox.
 *
 * Deterministic test hooks, keyed on the beneficiary account number:
 *   ...0000  transfer is rejected (definitive failure)
 *   ...9999  transfer is accepted as pending, settles via webhook shortly after
 *   ...5555  first call times out (unknown outcome) but the transfer WAS made,
 *            exercising verify-before-retry reconciliation
 */
export class SimulatedPaymentProvider implements PaymentProvider {
  readonly name = 'simulator';
  readonly simulated = true;
  /** Set by the app: delivers simulated webhooks through the real webhook pipeline. */
  deliver?: (event: NormalizedEvent) => Promise<void>;
  /** Milliseconds before async webhooks fire. Tests set 0 and flush manually. */
  webhookDelayMs = 1500;
  /** Clock for provider timestamps; tests share the app clock. */
  now: () => Date = () => new Date();

  private recipients = new Map<string, { accountNumber: string; name: string }>();
  private transfers = new Map<string, { status: TransferStatus; amount: number; failureReason?: string }>();
  private payIns = new Map<string, PayInRecord>();
  private timedOutOnce = new Set<string>();

  private schedule(event: NormalizedEvent) {
    const fire = () => this.deliver?.(event).catch(() => {});
    if (this.webhookDelayMs <= 0) queueMicrotask(fire);
    else setTimeout(fire, this.webhookDelayMs).unref?.();
  }

  async listBanks(): Promise<Bank[]> {
    return [
      { code: '044', name: 'Access Bank' },
      { code: '058', name: 'Guaranty Trust Bank' },
      { code: '057', name: 'Zenith Bank' },
      { code: '033', name: 'United Bank For Africa' },
      { code: '011', name: 'First Bank of Nigeria' },
      { code: '999', name: 'Sandbox Test Bank' },
    ];
  }

  async resolveAccount(accountNumber: string, bankCode: string) {
    if (!/^\d{10}$/.test(accountNumber)) throw new ProviderError('Could not resolve account name. Check the account number.', true);
    if (accountNumber.startsWith('000')) throw new ProviderError('Account not found at this bank.', true);
    const names = ['Adaeze Okafor', 'Tunde Bakare', 'Chinedu Eze', 'Funmi Adeyemi', 'Ibrahim Musa', 'Ngozi Nwosu'];
    return { accountName: names[(Number(accountNumber.slice(-2)) + Number(bankCode)) % names.length].toUpperCase() };
  }

  async createRecipient(input: { name: string; accountNumber: string; bankCode: string }) {
    // The account number is embedded in the code so saved beneficiaries keep working after a
    // restart (the simulator's memory is lost, the database is not).
    const code = `RCP_sim_${input.accountNumber}_${randomBytes(4).toString('hex')}`;
    this.recipients.set(code, { accountNumber: input.accountNumber, name: input.name });
    return { recipientCode: code };
  }

  async provisionVirtualAccount(input: { email: string; firstName: string; lastName: string }): Promise<VirtualAccountResult> {
    const digits = String(parseInt(randomBytes(4).toString('hex'), 16)).padStart(10, '0').slice(-9);
    return {
      status: 'active',
      customerCode: `CUS_sim_${randomBytes(5).toString('hex')}`,
      accountNumber: `9${digits}`,
      accountName: `PAYSPLIT/${input.firstName} ${input.lastName}`.toUpperCase(),
      bankName: 'Sandbox Test Bank',
    };
  }

  async initiatePayIn(input: { reference: string; amount: number; email: string; metadata: Record<string, unknown> }) {
    // No hosted checkout: the payment "succeeds" and the webhook follows.
    this.payIns.set(input.reference, {
      status: 'success',
      reference: input.reference,
      amount: input.amount,
      currency: 'NGN',
      paidAt: this.now(),
      metadata: input.metadata,
      payerName: 'ACME PAYROLL LTD',
    });
    this.schedule({ kind: 'payin.success', key: `sim-payin:${input.reference}`, reference: input.reference });
    return {};
  }

  /** Simulates an employer transfer into a user's virtual account. */
  simulateVirtualAccountCredit(reference: string, amount: number, accountNumber: string, customerCode: string) {
    this.payIns.set(reference, { status: 'success', reference, amount, currency: 'NGN', paidAt: this.now(), metadata: {}, customerCode, receiverAccountNumber: accountNumber, payerName: 'ACME PAYROLL LTD' });
    this.schedule({ kind: 'payin.success', key: `sim-payin:${reference}`, reference });
  }

  async verifyPayIn(reference: string): Promise<PayInRecord> {
    return this.payIns.get(reference) ?? { status: 'not_found', reference, amount: 0, currency: 'NGN' };
  }

  async transfer(input: { reference: string; amount: number; recipientCode: string; reason: string }) {
    const existing = this.transfers.get(input.reference);
    if (existing) {
      // Same reference = same transfer. Never pays twice.
      throw new ProviderError('Duplicate transfer reference', true, 'duplicate_reference');
    }
    const embedded = /^RCP_sim_(\d{10})_/.exec(input.recipientCode)?.[1];
    const r = this.recipients.get(input.recipientCode) ?? (embedded ? { accountNumber: embedded, name: '' } : undefined);
    if (!r) throw new ProviderError('Recipient not found', true);
    if (r.accountNumber.endsWith('0000')) {
      this.transfers.set(input.reference, { status: 'failed', amount: input.amount, failureReason: 'Beneficiary bank rejected the transfer' });
      return { status: 'failed', failureReason: 'Beneficiary bank rejected the transfer' } as const;
    }
    if (r.accountNumber.endsWith('5555') && !this.timedOutOnce.has(input.reference)) {
      this.timedOutOnce.add(input.reference);
      this.transfers.set(input.reference, { status: 'success', amount: input.amount });
      throw new ProviderError('Simulated gateway timeout', false);
    }
    if (r.accountNumber.endsWith('9999')) {
      this.transfers.set(input.reference, { status: 'pending', amount: input.amount });
      setTimeout(() => {
        this.transfers.set(input.reference, { status: 'success', amount: input.amount });
        this.deliver?.({ kind: 'transfer.success', key: `sim-trf:${input.reference}`, reference: input.reference }).catch(() => {});
      }, Math.max(this.webhookDelayMs, 10) * 2).unref?.();
      return { status: 'pending', providerReference: `TRF_sim_${input.reference.slice(-8)}` } as const;
    }
    this.transfers.set(input.reference, { status: 'success', amount: input.amount });
    return { status: 'success', providerReference: `TRF_sim_${input.reference.slice(-8)}` } as const;
  }

  async verifyTransfer(reference: string) {
    const t = this.transfers.get(reference);
    return t ? { status: t.status, failureReason: t.failureReason } : { status: 'not_found' as const };
  }

  parseWebhook(): NormalizedEvent {
    throw new Error('The simulator delivers events in-process; it has no webhook endpoint.');
  }

}
