import type { IdType, IdentityResult, KycProvider, LivenessResult, SelfieResult } from './port.js';

/**
 * Offline KYC simulator for local dev and tests (used only when no Dojah keys
 * are configured). Mirrors the Dojah sandbox test identities:
 * BVN 22222222222 and NIN 70123456789 are found; any other number is not.
 * A selfie smaller than 2KB is treated as "no face detected".
 */
export class SimulatedKycProvider implements KycProvider {
  readonly name = 'kyc-simulator';
  readonly simulated = true;
  readonly idTypes: IdType[] = ['bvn', 'nin'];

  async lookupIdentity(idType: IdType, idNumber: string): Promise<IdentityResult> {
    const ok = (idType === 'bvn' && idNumber === '22222222222') || (idType === 'nin' && idNumber === '70123456789');
    return ok ? { found: true, firstName: 'JOHN', lastName: 'DOE', dateOfBirth: '1990-01-01', providerReference: `sim-${idType}` } : { found: false };
  }

  async verifySelfie(_t: IdType, _n: string, imageBase64: string): Promise<SelfieResult> {
    const ok = imageBase64.length > 2048;
    return { match: ok, confidence: ok ? 92 : 5 };
  }

  async checkLiveness(imageBase64: string): Promise<LivenessResult> {
    const ok = imageBase64.length > 2048;
    return { live: ok, probability: ok ? 88 : 3 };
  }
}
