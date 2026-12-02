import crypto from 'crypto';

// Runtime-generated fallback secret ensures tokens cannot be forged with a hardcoded string
// while allowing operators to configure a stable JWT_SECRET in server environment variables.
const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');

function getJwtSecret(): string {
  const envSecret = process.env.JWT_SECRET?.trim();
  return envSecret && envSecret.length >= 16 ? envSecret : EPHEMERAL_FALLBACK_SECRET;
}

export interface SessionJwtPayload {
  sub: string;
  email: string;
  alternateEmails?: string[];
  badgeId: string;
  name: string;
  role: string;
  orgId: string;
  orgName: string;
  isChiefAdmin?: boolean;
  iat: number;
  exp: number;
}

export const SAYANDIP_IDENTIFIERS = new Set([
  'sayandipmallickclassf@gmail.com',
  '2023meb017.sayandip@students.iiests.ac.in',
  'chief-eng-01',
  '2023meb017',
  'admin-me',
  'sayandip',
]);

export const DESIGNATED_ADMIN_EMAILS = new Set([
  'sayandipmallickclassf@gmail.com',
  '2023meb017.sayandip@students.iiests.ac.in',
  'nilesh.banik@mech.iiests.ac.in',
  '2023meb003.nilesh@students.iiests.ac.in',
  'soumyajit.chakraborty@mech.iiests.ac.in',
  '2023meb015.soumyajit@students.iiests.ac.in',
  'chitrayan.biswas@mech.iiests.ac.in',
  '2023meb019.chitrayan@students.iiests.ac.in',
]);

export const DESIGNATED_ADMIN_BADGES = new Set([
  'CHIEF-ENG-01',
  '2023MEB017',
  '2023MEB003',
  '2023MEB015',
  '2023MEB019',
]);

export function isSayandipIdentity(
  actor:
    | string
    | { email?: string; badgeId?: string; id?: string; sub?: string; alternateEmails?: string[] }
    | null
    | undefined
): boolean {
  if (!actor) return false;
  if (typeof actor === 'string') {
    return SAYANDIP_IDENTIFIERS.has(actor.trim().toLowerCase());
  }
  const candidates = [
    actor.email,
    actor.badgeId,
    actor.id,
    actor.sub,
    ...(actor.alternateEmails || []),
  ];
  return candidates.some((v) => typeof v === 'string' && SAYANDIP_IDENTIFIERS.has(v.trim().toLowerCase()));
}

export function isDesignatedAdminIdentity(
  actor:
    | string
    | { email?: string; badgeId?: string; role?: string; alternateEmails?: string[] }
    | null
    | undefined
): boolean {
  if (!actor) return false;
  if (typeof actor === 'string') {
    const trimmed = actor.trim();
    return (
      DESIGNATED_ADMIN_EMAILS.has(trimmed.toLowerCase()) ||
      DESIGNATED_ADMIN_BADGES.has(trimmed.toUpperCase())
    );
  }
  if (actor.role === 'SYSTEM_ADMIN' || actor.role === 'admin') return true;
  const emailCandidates = [actor.email, ...(actor.alternateEmails || [])];
  if (emailCandidates.some((e) => typeof e === 'string' && DESIGNATED_ADMIN_EMAILS.has(e.trim().toLowerCase()))) {
    return true;
  }
  if (actor.badgeId && DESIGNATED_ADMIN_BADGES.has(actor.badgeId.trim().toUpperCase())) {
    return true;
  }
  return false;
}

/**
 * Hashes a plaintext password using salted scrypt (scrypt$<saltHex>$<derivedHex>).
 */
export function hashPasswordSecure(plain: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plain, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

/**
 * Legacy SHA-256 helper retained solely for verifying pre-existing persisted hashes
 * so no previously saved user password is lost during upgrade.
 */
export function hashLegacySha256(plain: string): string {
  return crypto.createHash('sha256').update(plain).digest('hex');
}

export function isPasswordAlreadyHashed(value: string): boolean {
  if (!value) return false;
  if (value.startsWith('scrypt$')) return true;
  return /^[a-f0-9]{64}$/i.test(value);
}

export function needsPasswordRehash(storedHash: string | undefined): boolean {
  if (!storedHash) return true;
  return !storedHash.startsWith('scrypt$');
}

/**
 * Verifies a plaintext password against a stored scrypt hash or legacy sha256 hash
 * using constant-time comparison.
 */
export function verifyPasswordSecure(plain: string, storedHash: string | undefined): boolean {
  if (!plain || !storedHash) return false;

  if (storedHash.startsWith('scrypt$')) {
    const parts = storedHash.split('$');
    if (parts.length !== 3) return false;
    const [, salt, expectedHex] = parts;
    try {
      const derived = crypto.scryptSync(plain, salt, 64);
      const expected = Buffer.from(expectedHex, 'hex');
      if (derived.length !== expected.length) return false;
      return crypto.timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  }

  // Legacy 64-hex SHA-256 hash verification (auto-upgraded on login)
  if (/^[a-f0-9]{64}$/i.test(storedHash)) {
    try {
      const actual = Buffer.from(hashLegacySha256(plain), 'hex');
      const expected = Buffer.from(storedHash, 'hex');
      if (actual.length !== expected.length) return false;
      return crypto.timingSafeEqual(actual, expected);
    } catch {
      return false;
    }
  }

  return false;
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(input: string): string {
  let normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  while (normalized.length % 4 !== 0) {
    normalized += '=';
  }
  return Buffer.from(normalized, 'base64').toString('utf-8');
}

/**
 * Issues a standard HMAC-SHA256 signed JWT (HS256) with 12-hour TTL.
 */
export function signSessionJwt(
  claims: Omit<SessionJwtPayload, 'iat' | 'exp'>,
  ttlSeconds = 12 * 3600
): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = { alg: 'HS256', typ: 'JWT' };
  const payload: SessionJwtPayload = {
    ...claims,
    iat: nowSec,
    exp: nowSec + ttlSeconds,
  };
  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = crypto
    .createHmac('sha256', getJwtSecret())
    .update(signingInput)
    .digest();
  return `${signingInput}.${base64UrlEncode(signature)}`;
}

/**
 * Verifies an HMAC-SHA256 JWT signature and expiration timestamp.
 */
export function verifySessionJwt(token: string | undefined | null): SessionJwtPayload | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.trim().split('.');
  if (parts.length !== 3) return null;
  const [encodedHeader, encodedPayload, encodedSig] = parts;

  try {
    const header = JSON.parse(base64UrlDecode(encodedHeader));
    if (header?.alg !== 'HS256' || header?.typ !== 'JWT') return null;

    const signingInput = `${encodedHeader}.${encodedPayload}`;
    const expectedSig = base64UrlEncode(
      crypto.createHmac('sha256', getJwtSecret()).update(signingInput).digest()
    );

    const a = Buffer.from(encodedSig, 'utf-8');
    const b = Buffer.from(expectedSig, 'utf-8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

    const payload = JSON.parse(base64UrlDecode(encodedPayload)) as SessionJwtPayload;
    const nowSec = Math.floor(Date.now() / 1000);
    if (!payload.sub || !payload.exp || payload.exp <= nowSec) return null;

    return payload;
  } catch {
    return null;
  }
}
