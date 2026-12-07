import type { Ctx } from '../context.js';
import { config } from '../lib/config.js';
import { decrypt, encrypt } from '../lib/crypto.js';
import { AppError, ProviderError, badRequest, providerUnavailable } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import type { IdType } from '../providers/kyc/port.js';
import { audit, type Actor } from './audit.js';
import { enqueue } from './jobs.js';
import { notify } from './notifications.js';

/**
 * Normalised verification statuses (PRD FR-05):
 *   not_started → in_progress (identity found, liveness next)
 *   action_required (user must retry something) | pending_review
 *   approved | rejected
 * Overall status becomes `approved` only after identity AND liveness pass.
 */
export type KycStatus = 'not_started' | 'in_progress' | 'pending_review' | 'action_required' | 'approved' | 'rejected';

const MAX_LIVENESS_ATTEMPTS = 5;

const norm = (s?: string) => (s ?? '').toLowerCase().replace(/[^a-z]/g, '');

async function latest(ctx: Ctx, userId: string) {
  const { rows } = await ctx.db.query<any>('SELECT * FROM kyc_verifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1', [userId]);
  return rows[0] ?? null;
}

export async function kycStatus(ctx: Ctx, userId: string) {
  const { rows } = await ctx.db.query<any>('SELECT kyc_status, country, phone FROM users WHERE id = $1', [userId]);
  const v = await latest(ctx, userId);
  const provider = rows[0]?.country ? ctx.kycFor(rows[0].country) : null;
  return {
    status: rows[0].kyc_status as KycStatus,
    profileComplete: Boolean(rows[0].country && rows[0].phone),
    country: rows[0].country,
    regionSupported: Boolean(provider),
    idTypes: provider?.idTypes ?? [],
    providerSimulated: provider?.simulated ?? false,
    verification: v && {
      id: v.id,
      idType: v.id_type,
      idMasked: `•••••••${v.id_last4}`,
      identityStatus: v.identity_status,
      livenessStatus: v.liveness_status,
      livenessAttemptsLeft: Math.max(0, MAX_LIVENESS_ATTEMPTS - v.liveness_attempts),
      failureReason: v.failure_reason,
      nameMatch: v.checks?.nameMatch ?? null,
      updatedAt: v.updated_at,
      approvedAt: v.approved_at,
    },
  };
}

async function setUserStatus(q: { query: Ctx['db']['query'] }, userId: string, status: KycStatus) {
  await q.query('UPDATE users SET kyc_status = $2, updated_at = now() WHERE id = $1', [userId, status]);
}

/** Step 1: look up the BVN or NIN with the regional provider. */
export async function submitIdentity(ctx: Ctx, actor: Actor & { id: string }, idType: IdType, idNumber: string) {
  const { rows } = await ctx.db.query<any>('SELECT first_name, last_name, country, phone, kyc_status FROM users WHERE id = $1', [actor.id]);
  const user = rows[0];
  if (user.kyc_status === 'approved') throw badRequest('Your identity is already verified.');
  if (!user.country || !user.phone) throw new AppError(422, 'profile_incomplete', 'Add your country and phone number first.');
  const provider = ctx.kycFor(user.country);
  if (!provider) throw new AppError(422, 'region_unsupported', 'Identity verification is not yet available in your country.');
  if (!provider.idTypes.includes(idType)) throw badRequest('That ID type is not supported in your country.');
  if (!/^\d{11}$/.test(idNumber)) throw badRequest(`${idType.toUpperCase()} must be 11 digits.`);

  let identity;
  try {
    identity = await provider.lookupIdentity(idType, idNumber);
  } catch (err) {
    logger.warn({ err: (err as Error).message, provider: provider.name }, 'kyc identity lookup failed');
    if (err instanceof ProviderError && err.definitive) throw new AppError(422, 'kyc_rejected_input', 'The verification service could not process that number. Check it and try again.');
    throw providerUnavailable('The identity verification service is temporarily unavailable. Your progress is saved; please try again shortly.');
  }

  const nameMatch = identity.found && norm(identity.lastName) === norm(user.last_name) && norm(identity.firstName) === norm(user.first_name);
  const identityPassed = identity.found && (nameMatch || !config.KYC_REQUIRE_NAME_MATCH);
  const status: KycStatus = identityPassed ? 'in_progress' : 'action_required';
  const reason = !identity.found
    ? `We couldn't find a record for that ${idType.toUpperCase()}. Check the number and try again.`
    : !identityPassed
      ? `The name on your ${idType.toUpperCase()} doesn't match your profile name.`
      : null;

  await ctx.db.tx(async (q) => {
    await q.query(
      `INSERT INTO kyc_verifications (user_id, provider, country, id_type, id_number_enc, id_last4, status, identity_status, liveness_status, provider_reference, checks, failure_reason)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'not_started',$9,$10,$11)`,
      [
        actor.id,
        provider.name,
        user.country,
        idType,
        encrypt(idNumber),
        idNumber.slice(-4),
        status,
        identityPassed ? 'passed' : 'failed',
        identity.providerReference ?? null,
        JSON.stringify({ found: identity.found, nameMatch }),
        reason,
      ],
    );
    await setUserStatus(q, actor.id, status);
    await audit(q, actor, 'kyc.identity_submitted', { type: 'user', id: actor.id }, { idType, passed: identityPassed, provider: provider.name });
  });
  return kycStatus(ctx, actor.id);
}

/** Step 2: selfie → passive liveness + face match against the ID photo. */
export async function submitLiveness(ctx: Ctx, actor: Actor & { id: string }, imageBase64: string) {
  const v = await latest(ctx, actor.id);
  if (!v || v.identity_status !== 'passed') throw new AppError(422, 'identity_required', 'Verify your BVN or NIN first.');
  if (v.status === 'approved') throw badRequest('Your identity is already verified.');
  if (v.liveness_attempts >= MAX_LIVENESS_ATTEMPTS) throw new AppError(422, 'liveness_attempts_exhausted', 'You have used all liveness attempts. Contact support to continue.');
  const image = imageBase64.replace(/^data:image\/\w+;base64,/, '');
  if (image.length < 1000 || image.length > 2_800_000 || !/^[A-Za-z0-9+/=]+$/.test(image)) throw badRequest('The selfie image is missing or too large.');

  const provider = ctx.kycFor(v.country);
  if (!provider) throw new AppError(422, 'region_unsupported', 'Identity verification is not yet available in your country.');
  let live, face;
  try {
    [live, face] = await Promise.all([provider.checkLiveness(image), provider.verifySelfie(v.id_type, decrypt(v.id_number_enc), image)]);
  } catch (err) {
    logger.warn({ err: (err as Error).message, provider: provider.name }, 'kyc liveness call failed');
    throw providerUnavailable('The liveness service is temporarily unavailable. This attempt was not counted; please try again.');
  }

  const passed = live.live && face.match && face.confidence >= config.KYC_MIN_SELFIE_CONFIDENCE;
  const attempts = v.liveness_attempts + 1;
  const status: KycStatus = passed ? 'approved' : attempts >= MAX_LIVENESS_ATTEMPTS ? 'rejected' : 'action_required';
  const reason = passed
    ? null
    : !live.live
      ? 'We could not confirm a live person. Face the camera in good light, remove glasses or hats, and try again.'
      : 'Your selfie did not match the photo on your ID record. Try again in good light.';

  await ctx.db.tx(async (q) => {
    await q.query(
      `UPDATE kyc_verifications SET status = $2, liveness_status = $3, liveness_attempts = $4, failure_reason = $5,
              checks = checks || $6::jsonb, updated_at = now(), approved_at = CASE WHEN $2 = 'approved' THEN now() ELSE NULL END
        WHERE id = $1`,
      [v.id, status, passed ? 'passed' : 'failed', attempts, reason, JSON.stringify({ liveness: live.probability, faceMatch: face.confidence })],
    );
    await setUserStatus(q, actor.id, status);
    await audit(q, actor, 'kyc.liveness_submitted', { type: 'user', id: actor.id }, { passed, attempts, provider: provider.name });
    if (status === 'approved') {
      await notify(q, {
        userId: actor.id,
        type: 'kyc',
        severity: 'success',
        title: 'Identity verified',
        body: 'Your identity is verified. We are now setting up your dedicated salary account.',
        link: '/dashboard',
        dedupeKey: `kyc-approved:${v.id}`,
        email: { subject: 'You are verified on PaySplit' },
      });
      await enqueue(q, 'provision_salary_account', { userId: actor.id }, { dedupeKey: `provision:${actor.id}` });
    } else if (status === 'rejected') {
      await notify(q, {
        userId: actor.id,
        type: 'kyc',
        severity: 'error',
        title: 'Identity verification unsuccessful',
        body: 'We could not verify your identity after several attempts. Contact support to continue.',
        dedupeKey: `kyc-rejected:${v.id}`,
        email: { subject: 'Your PaySplit verification was unsuccessful' },
      });
    }
  });
  return kycStatus(ctx, actor.id);
}
