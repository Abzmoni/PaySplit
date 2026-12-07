import type { Ctx } from '../context.js';
import { config } from '../lib/config.js';
import { hashPassword, randomToken, sha256, verifyPassword } from '../lib/crypto.js';
import { AppError, badRequest, unauthorized } from '../lib/errors.js';
import { audit, type Actor } from './audit.js';
import { button, enqueueDirectEmail, notify } from './notifications.js';

export interface SessionUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: 'user' | 'admin';
  emailVerified: boolean;
  kycStatus: string;
  sessionId: string;
}

const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;
const VERIFY_TTL_H = 24;
const RESET_TTL_MIN = 30;

export const PASSWORD_RULES = 'At least 10 characters, with an uppercase letter, a lowercase letter and a number.';
export function checkPasswordStrength(pw: string) {
  if (pw.length < 10 || pw.length > 128 || !/[a-z]/.test(pw) || !/[A-Z]/.test(pw) || !/\d/.test(pw)) {
    throw new AppError(422, 'weak_password', PASSWORD_RULES);
  }
}

// A fixed hash to compare against when the email is unknown, so response time does not reveal which emails exist.
let dummyHash: Promise<string> | undefined;

async function issueToken(ctx: Ctx, userId: string, purpose: 'verify_email' | 'reset_password', ttlMs: number) {
  const token = randomToken();
  await ctx.db.query(`UPDATE email_tokens SET used_at = now() WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL`, [userId, purpose]);
  await ctx.db.query('INSERT INTO email_tokens (user_id, purpose, token_hash, expires_at) VALUES ($1,$2,$3,$4)', [
    userId,
    purpose,
    sha256(token),
    new Date(ctx.now().getTime() + ttlMs),
  ]);
  return token;
}

async function sendVerification(ctx: Ctx, user: { id: string; email: string; first_name: string }) {
  const token = await issueToken(ctx, user.id, 'verify_email', VERIFY_TTL_H * 3600_000);
  const link = `${config.APP_URL}/verify-email?token=${token}`;
  await enqueueDirectEmail(
    ctx.db,
    { email: user.email, name: user.first_name },
    'Verify your PaySplit email',
    `<p>Hi ${user.first_name}, welcome to PaySplit.</p><p>Confirm your email address to continue setting up your account. This link expires in ${VERIFY_TTL_H} hours.</p>${button(link, 'Verify email')}`,
    `Welcome to PaySplit. Verify your email: ${link}`,
  );
}

export async function register(ctx: Ctx, input: { firstName: string; lastName: string; email: string; password: string }, ip?: string) {
  checkPasswordStrength(input.password);
  const email = input.email.trim().toLowerCase();
  const existing = await ctx.db.query<{ id: string; first_name: string }>('SELECT id, first_name FROM users WHERE lower(email) = $1', [email]);
  if (existing.rows[0]) {
    // Do not reveal that the email is registered. Tell the owner instead.
    await enqueueDirectEmail(
      ctx.db,
      { email, name: existing.rows[0].first_name },
      'Someone tried to register with your email',
      `<p>Someone tried to create a PaySplit account with this email address. If it was you, sign in or reset your password instead.</p>${button(`${config.APP_URL}/login`, 'Sign in')}`,
      `Someone tried to create a PaySplit account with this email. If it was you, sign in or reset your password: ${config.APP_URL}/login`,
    );
    return;
  }
  const hash = await hashPassword(input.password);
  const { rows } = await ctx.db.query<{ id: string; email: string; first_name: string }>(
    `INSERT INTO users (email, first_name, last_name, password_hash) VALUES ($1,$2,$3,$4)
     ON CONFLICT DO NOTHING RETURNING id, email, first_name`,
    [email, input.firstName.trim(), input.lastName.trim(), hash],
  );
  if (!rows[0]) return; // lost a race with a concurrent identical signup
  await audit(ctx.db, { id: rows[0].id, role: 'user', ip }, 'user.registered', { type: 'user', id: rows[0].id });
  await sendVerification(ctx, rows[0]);
}

export async function resendVerification(ctx: Ctx, emailRaw: string) {
  const { rows } = await ctx.db.query<{ id: string; email: string; first_name: string; email_verified_at: Date | null }>(
    'SELECT id, email, first_name, email_verified_at FROM users WHERE lower(email) = $1',
    [emailRaw.trim().toLowerCase()],
  );
  if (rows[0] && !rows[0].email_verified_at) await sendVerification(ctx, rows[0]);
}

async function consumeToken(ctx: Ctx, token: string, purpose: 'verify_email' | 'reset_password') {
  const { rows } = await ctx.db.query<{ id: string; user_id: string }>(
    `UPDATE email_tokens SET used_at = now()
      WHERE token_hash = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > $3
      RETURNING id, user_id`,
    [sha256(token), purpose, ctx.now()],
  );
  if (!rows[0]) throw new AppError(400, 'invalid_token', 'This link is invalid or has expired. Request a new one.');
  return rows[0].user_id;
}

export async function verifyEmail(ctx: Ctx, token: string) {
  const userId = await consumeToken(ctx, token, 'verify_email');
  await ctx.db.tx(async (q) => {
    await q.query('UPDATE users SET email_verified_at = COALESCE(email_verified_at, now()), updated_at = now() WHERE id = $1', [userId]);
    await audit(q, { id: userId, role: 'user' }, 'user.email_verified', { type: 'user', id: userId });
    await notify(q, {
      userId,
      type: 'welcome',
      severity: 'success',
      title: 'Welcome to PaySplit',
      body: 'Your email is verified. Next: add your country and phone number, then verify your identity to unlock salary splitting.',
      link: '/onboarding',
      dedupeKey: `welcome:${userId}`,
      email: { subject: 'Welcome to PaySplit' },
    });
  });
}

export async function login(ctx: Ctx, input: { email: string; password: string; role: 'user' | 'admin'; ip?: string; userAgent?: string }) {
  const email = input.email.trim().toLowerCase();
  const { rows } = await ctx.db.query<any>('SELECT * FROM users WHERE lower(email) = $1', [email]);
  const user = rows[0];
  if (!user) {
    dummyHash ??= hashPassword('not-a-real-password-Aa1');
    await verifyPassword(input.password, await dummyHash);
    throw unauthorized('Incorrect email or password.');
  }
  if (user.locked_until && new Date(user.locked_until) > ctx.now()) {
    throw new AppError(429, 'account_locked', `Too many failed attempts. Try again after ${new Date(user.locked_until).toLocaleTimeString('en-NG', { timeZone: user.timezone })}, or reset your password.`);
  }
  const ok = await verifyPassword(input.password, user.password_hash);
  if (!ok || user.role !== input.role) {
    const fails = user.failed_logins + 1;
    const lock = fails >= MAX_FAILED_LOGINS ? new Date(ctx.now().getTime() + LOCK_MINUTES * 60_000) : null;
    await ctx.db.query('UPDATE users SET failed_logins = $2, locked_until = $3 WHERE id = $1', [user.id, lock ? 0 : fails, lock]);
    await audit(ctx.db, { id: user.id, role: user.role, ip: input.ip }, 'auth.login_failed', { type: 'user', id: user.id }, { locked: Boolean(lock) });
    if (lock) {
      await notify(ctx.db, {
        userId: user.id,
        type: 'security',
        severity: 'warning',
        title: 'Account temporarily locked',
        body: `We locked sign-in for ${LOCK_MINUTES} minutes after ${MAX_FAILED_LOGINS} failed attempts. If this wasn't you, reset your password.`,
        email: { subject: 'PaySplit security alert: sign-in locked' },
      });
    }
    throw unauthorized('Incorrect email or password.');
  }

  const token = randomToken();
  const expires = new Date(ctx.now().getTime() + config.SESSION_TTL_HOURS * 3600_000);
  const known = await ctx.db.query('SELECT 1 FROM sessions WHERE user_id = $1 AND user_agent = $2 AND ip = $3 LIMIT 1', [user.id, input.userAgent ?? null, input.ip ?? null]);
  await ctx.db.query('INSERT INTO sessions (token_hash, user_id, ip, user_agent, expires_at) VALUES ($1,$2,$3,$4,$5)', [
    sha256(token),
    user.id,
    input.ip ?? null,
    input.userAgent ?? null,
    expires,
  ]);
  await ctx.db.query('UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1', [user.id]);
  await audit(ctx.db, { id: user.id, role: user.role, ip: input.ip }, 'auth.login', { type: 'user', id: user.id });
  if (!known.rows[0] && user.last_login_at) {
    await notify(ctx.db, {
      userId: user.id,
      type: 'security',
      title: 'New sign-in to your account',
      body: `A new sign-in from ${summariseAgent(input.userAgent)} at ${ctx.now().toLocaleString('en-NG', { timeZone: user.timezone })}. If this wasn't you, change your password now.`,
      link: '/settings/security',
      email: { subject: 'New sign-in to PaySplit' },
    });
  }
  return { token, expires };
}

function summariseAgent(ua?: string) {
  if (!ua) return 'an unknown device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'a browser';
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Linux/.test(ua) ? 'Linux' : 'an unknown OS';
  return `${browser} on ${os}`;
}

export async function sessionUser(ctx: Ctx, token: string | undefined): Promise<SessionUser | null> {
  if (!token) return null;
  const { rows } = await ctx.db.query<any>(
    `SELECT s.id AS session_id, s.last_seen_at, u.id, u.email, u.first_name, u.last_name, u.role, u.email_verified_at, u.kyc_status
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > $2`,
    [sha256(token), ctx.now()],
  );
  const r = rows[0];
  if (!r) return null;
  if (ctx.now().getTime() - new Date(r.last_seen_at).getTime() > 60_000) {
    await ctx.db.query('UPDATE sessions SET last_seen_at = now() WHERE id = $1', [r.session_id]);
  }
  return {
    id: r.id,
    email: r.email,
    firstName: r.first_name,
    lastName: r.last_name,
    role: r.role,
    emailVerified: Boolean(r.email_verified_at),
    kycStatus: r.kyc_status,
    sessionId: r.session_id,
  };
}

export async function logout(ctx: Ctx, sessionId: string) {
  await ctx.db.query('UPDATE sessions SET revoked_at = now() WHERE id = $1', [sessionId]);
}

export async function forgotPassword(ctx: Ctx, emailRaw: string, role: 'user' | 'admin') {
  const { rows } = await ctx.db.query<{ id: string; email: string; first_name: string }>(
    'SELECT id, email, first_name FROM users WHERE lower(email) = $1 AND role = $2',
    [emailRaw.trim().toLowerCase(), role],
  );
  const u = rows[0];
  if (!u) return; // same response either way
  const token = await issueToken(ctx, u.id, 'reset_password', RESET_TTL_MIN * 60_000);
  const link = `${config.APP_URL}${role === 'admin' ? '/admin' : ''}/reset-password?token=${token}`;
  await enqueueDirectEmail(
    ctx.db,
    { email: u.email, name: u.first_name },
    'Reset your PaySplit password',
    `<p>We received a request to reset your password. This link expires in ${RESET_TTL_MIN} minutes. If you didn't ask for this, you can ignore this email.</p>${button(link, 'Reset password')}`,
    `Reset your PaySplit password (expires in ${RESET_TTL_MIN} minutes): ${link}`,
  );
  await audit(ctx.db, { id: u.id, role }, 'auth.password_reset_requested', { type: 'user', id: u.id });
}

export async function resetPassword(ctx: Ctx, token: string, password: string) {
  checkPasswordStrength(password);
  const userId = await consumeToken(ctx, token, 'reset_password');
  const hash = await hashPassword(password);
  await ctx.db.tx(async (q) => {
    await q.query('UPDATE users SET password_hash = $2, failed_logins = 0, locked_until = NULL, updated_at = now() WHERE id = $1', [userId, hash]);
    await q.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
    await audit(q, { id: userId, role: 'user' }, 'auth.password_reset', { type: 'user', id: userId });
    await notify(q, {
      userId,
      type: 'security',
      title: 'Your password was changed',
      body: 'Your PaySplit password was reset and all other sessions were signed out. If this wasn’t you, contact support immediately.',
      email: { subject: 'Your PaySplit password was changed' },
    });
  });
}

export async function changePassword(ctx: Ctx, actor: Actor & { id: string }, sessionId: string, current: string, next: string) {
  checkPasswordStrength(next);
  const { rows } = await ctx.db.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [actor.id]);
  if (!rows[0] || !(await verifyPassword(current, rows[0].password_hash))) throw badRequest('Your current password is incorrect.');
  const hash = await hashPassword(next);
  await ctx.db.tx(async (q) => {
    await q.query('UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1', [actor.id, hash]);
    await q.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL', [actor.id, sessionId]);
    await audit(q, actor, 'auth.password_changed', { type: 'user', id: actor.id });
    await notify(q, {
      userId: actor.id,
      type: 'security',
      title: 'Your password was changed',
      body: 'Your password was changed and your other sessions were signed out.',
      email: { subject: 'Your PaySplit password was changed' },
    });
  });
}

/** Creates or updates the bootstrap admin from ADMIN_EMAIL / ADMIN_PASSWORD. */
export async function ensureAdmin(ctx: Ctx) {
  if (!config.ADMIN_EMAIL || !config.ADMIN_PASSWORD) return;
  const email = config.ADMIN_EMAIL.toLowerCase();
  const { rows } = await ctx.db.query<{ id: string }>('SELECT id FROM users WHERE lower(email) = $1', [email]);
  if (rows[0]) return;
  await ctx.db.query(
    `INSERT INTO users (email, first_name, last_name, password_hash, role, email_verified_at, kyc_status) VALUES ($1,'Platform','Admin',$2,'admin',now(),'not_applicable')`,
    [email, await hashPassword(config.ADMIN_PASSWORD)],
  );
}
