/**
 * Verification port. One normalised model for every region; the region
 * router picks the adapter. Images are base64 JPEG without a data: prefix.
 */
export type IdType = 'bvn' | 'nin';

export interface IdentityResult {
  found: boolean;
  firstName?: string;
  lastName?: string;
  dateOfBirth?: string;
  providerReference?: string;
}

export interface SelfieResult {
  match: boolean;
  confidence: number; // 0-100
}

export interface LivenessResult {
  live: boolean;
  probability: number; // 0-100
}

export interface KycProvider {
  readonly name: string;
  readonly simulated: boolean;
  /** ID types offered in this region, in display order. */
  readonly idTypes: IdType[];
  lookupIdentity(idType: IdType, idNumber: string): Promise<IdentityResult>;
  /** Compare a selfie with the photo on record for the identity. */
  verifySelfie(idType: IdType, idNumber: string, imageBase64: string): Promise<SelfieResult>;
  /** Passive liveness check on a single frame. */
  checkLiveness(imageBase64: string): Promise<LivenessResult>;
}
