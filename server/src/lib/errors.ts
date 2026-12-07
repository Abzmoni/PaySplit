/** Errors that are safe to show to the client. Anything else becomes a generic 500. */
export class AppError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const badRequest = (msg: string, details?: unknown) => new AppError(400, 'bad_request', msg, details);
export const unauthorized = (msg = 'Please sign in to continue.') => new AppError(401, 'unauthorized', msg);
export const forbidden = (msg = 'You do not have access to this resource.') => new AppError(403, 'forbidden', msg);
export const notFound = (what = 'Resource') => new AppError(404, 'not_found', `${what} not found.`);
export const conflict = (msg: string, details?: unknown) => new AppError(409, 'conflict', msg, details);
export const unprocessable = (code: string, msg: string, details?: unknown) => new AppError(422, code, msg, details);
export const kycRequired = () =>
  new AppError(403, 'kyc_required', 'Complete identity verification to unlock money movement.');
export const providerUnavailable = (msg = 'Our payment partner is temporarily unavailable. Please try again shortly.') =>
  new AppError(503, 'provider_unavailable', msg);

/** Thrown by provider adapters. `definitive` means the provider clearly rejected it (safe to fail); otherwise the outcome is unknown. */
export class ProviderError extends Error {
  constructor(
    message: string,
    public definitive: boolean,
    public providerCode?: string,
  ) {
    super(message);
  }
}
