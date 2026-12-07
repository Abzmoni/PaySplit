import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { config, isProd } from './config.js';

const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function scryptAsync(pw: string, salt: Buffer, len: number, opts: typeof SCRYPT): Promise<Buffer> {
  return new Promise((resolve, reject) => scrypt(pw, salt, len, opts, (err, key) => (err ? reject(err) : resolve(key))));
}

/** scrypt password hash, self-describing: scrypt$N$r$p$salt$hash */
export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(pw, salt, 64, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, N, r, p, salt, hash] = stored.split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const key = await scryptAsync(pw, Buffer.from(salt, 'base64'), expected.length, {
    N: Number(N),
    r: Number(r),
    p: Number(p),
    maxmem: SCRYPT.maxmem,
  });
  return timingSafeEqual(key, expected);
}

export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const hmacSha512 = (key: string, body: string | Buffer) => createHmac('sha512', key).update(body).digest('hex');

export function safeEqualHex(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return ab.length > 0 && ab.length === bb.length && timingSafeEqual(ab, bb);
}

// AES-256-GCM field encryption for PII at rest (BVN/NIN, bank account numbers).
let cachedKey: Buffer | undefined;
function dataKey(): Buffer {
  if (cachedKey) return cachedKey;
  if (config.DATA_ENCRYPTION_KEY) {
    const k = Buffer.from(config.DATA_ENCRYPTION_KEY, 'base64');
    if (k.length !== 32) throw new Error('DATA_ENCRYPTION_KEY must be 32 bytes, base64-encoded');
    cachedKey = k;
  } else {
    if (isProd) throw new Error('DATA_ENCRYPTION_KEY is required in production');
    cachedKey = createHash('sha256').update('paysplit-dev-only-key').digest();
  }
  return cachedKey;
}

export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', dataKey(), iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1.${iv.toString('base64')}.${c.getAuthTag().toString('base64')}.${ct.toString('base64')}`;
}

export function decrypt(blob: string): string {
  const [v, iv, tag, ct] = blob.split('.');
  if (v !== 'v1') throw new Error('unknown ciphertext version');
  const d = createDecipheriv('aes-256-gcm', dataKey(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
}

export const mask = (s: string, visible = 4) => `${'•'.repeat(Math.max(0, Math.min(6, s.length - visible)))}${s.slice(-visible)}`;

/**
 * Unique, human-friendly reference. Uses only [a-z0-9-] so it is valid as a
 * Paystack transfer reference too (which also acts as their idempotency key).
 */
export function reference(prefix: string): string {
  const d = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return `ps-${prefix.toLowerCase()}-${d}-${randomBytes(6).toString('hex')}`;
}
