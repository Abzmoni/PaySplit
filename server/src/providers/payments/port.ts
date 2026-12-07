/**
 * Payments port. The split engine, ledger and scheduler only ever see this
 * interface and its normalised statuses; vendor specifics live in adapters.
 */

export interface Bank {
  code: string;
  name: string;
}

export interface VirtualAccountResult {
  status: 'active' | 'pending';
  customerCode: string;
  accountNumber?: string;
  accountName?: string;
  bankName?: string;
  providerAccountId?: string;
}

export type PayInStatus = 'success' | 'pending' | 'failed' | 'not_found';
export type TransferStatus = 'success' | 'pending' | 'failed' | 'reversed' | 'not_found';

export interface PayInRecord {
  status: PayInStatus;
  reference: string;
  amount: number; // kobo
  currency: string;
  paidAt?: Date;
  metadata?: Record<string, unknown>;
  customerCode?: string;
  receiverAccountNumber?: string;
  payerName?: string;
}

/** A provider webhook mapped onto our own vocabulary. */
export type NormalizedEvent =
  | { kind: 'payin.success'; key: string; reference: string }
  | { kind: 'transfer.success' | 'transfer.failed' | 'transfer.reversed'; key: string; reference: string; reason?: string }
  | { kind: 'virtual_account.assigned'; key: string; customerCode: string; accountNumber: string; accountName: string; bankName: string; providerAccountId?: string }
  | { kind: 'virtual_account.failed'; key: string; customerCode: string; reason?: string }
  | { kind: 'ignored'; key: string; type: string };

export interface PaymentProvider {
  readonly name: string;
  /** True only for the in-process simulator used in local dev and tests. */
  readonly simulated: boolean;

  listBanks(): Promise<Bank[]>;
  /** Resolve the holder's name for an account. Throws ProviderError when it cannot. */
  resolveAccount(accountNumber: string, bankCode: string): Promise<{ accountName: string }>;
  createRecipient(input: { name: string; accountNumber: string; bankCode: string }): Promise<{ recipientCode: string }>;

  provisionVirtualAccount(input: { email: string; firstName: string; lastName: string; phone?: string | null }): Promise<VirtualAccountResult>;

  /** Start a test salary pay-in. Returns a hosted checkout URL when the provider needs one. */
  initiatePayIn(input: { reference: string; amount: number; email: string; metadata: Record<string, unknown>; callbackUrl: string }): Promise<{ checkoutUrl?: string }>;
  /** The provider's record of truth for a pay-in. */
  verifyPayIn(reference: string): Promise<PayInRecord>;

  /**
   * Send money. `reference` is our idempotency key and is passed to the
   * provider so a repeated call can never create a second payout.
   * Throws ProviderError(definitive=false) when the outcome is unknown.
   */
  transfer(input: { reference: string; amount: number; recipientCode: string; reason: string }): Promise<{ status: Exclude<TransferStatus, 'not_found' | 'reversed'>; providerReference?: string; failureReason?: string }>;
  verifyTransfer(reference: string): Promise<{ status: TransferStatus; failureReason?: string }>;

  /** Verify the signature and normalise. Throws on a bad signature. */
  parseWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): NormalizedEvent;
}
