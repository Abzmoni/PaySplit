import { ProviderError } from '../../lib/errors.js';
import type { IdType, IdentityResult, KycProvider, LivenessResult, SelfieResult } from './port.js';

/**
 * Dojah adapter (Nigeria): BVN / NIN lookup, selfie-to-ID face match and
 * passive liveness. Sandbox base URL https://sandbox.dojah.io; sandbox test
 * identities are BVN 22222222222 and NIN 70123456789.
 */
export class DojahProvider implements KycProvider {
  readonly name = 'dojah';
  readonly simulated = false;
  readonly idTypes: IdType[] = ['bvn', 'nin'];

  constructor(private appId: string, private secretKey: string, private baseUrl: string) {}

  private async call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: { AppId: this.appId, Authorization: this.secretKey, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(30_000),
      });
    } catch (err) {
      throw new ProviderError(`Verification service unreachable: ${(err as Error).message}`, false);
    }
    const json = (await res.json().catch(() => ({}))) as { entity?: any; error?: string };
    if (res.status >= 500 || res.status === 429) throw new ProviderError(json.error ?? `Verification service error ${res.status}`, false);
    if (res.status === 404) return { __notFound: true } as T;
    if (!res.ok) throw new ProviderError(json.error ?? `Verification request rejected (${res.status})`, true);
    return json.entity as T;
  }

  async lookupIdentity(idType: IdType, idNumber: string): Promise<IdentityResult> {
    const path = idType === 'bvn' ? `/api/v1/kyc/bvn/full?bvn=${idNumber}` : `/api/v1/kyc/nin?nin=${idNumber}`;
    const e = await this.call<any>('GET', path);
    if (!e || e.__notFound) return { found: false };
    return {
      found: true,
      firstName: e.first_name ?? e.firstname,
      lastName: e.last_name ?? e.surname ?? e.lastname,
      dateOfBirth: e.date_of_birth ?? e.birthdate,
      providerReference: e.reference ?? undefined,
    };
  }

  async verifySelfie(idType: IdType, idNumber: string, imageBase64: string): Promise<SelfieResult> {
    const path = idType === 'bvn' ? '/api/v1/kyc/bvn/verify' : '/api/v1/kyc/nin/verify';
    const e = await this.call<any>('POST', path, { [idType]: idNumber, selfie_image: imageBase64 });
    const sv = e?.selfie_verification ?? {};
    return { match: Boolean(sv.match), confidence: Number(sv.confidence_value ?? 0) };
  }

  async checkLiveness(imageBase64: string): Promise<LivenessResult> {
    const e = await this.call<any>('POST', '/api/v1/ml/liveness', { image: imageBase64 });
    const l = e?.liveness ?? {};
    const p = Number(l.liveness_probability ?? 0);
    return { live: Boolean(l.liveness_check), probability: p <= 1 ? Math.round(p * 100) : Math.round(p) };
  }
}
