import { createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';

const KEY_LEN = 32;
export const MAX_PASSWORD_LENGTH = 128;
const SCRYPT_N = 32768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;

function scryptMaxmem(n: number, r: number): number {
  return Math.max(64 * 1024 * 1024, 256 * n * r);
}

export function hashPassword(password: string): string {
  if (typeof password !== 'string' || password.length > MAX_PASSWORD_LENGTH) {
    throw new RangeError('password exceeds maximum length');
  }
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, KEY_LEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: scryptMaxmem(SCRYPT_N, SCRYPT_R),
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

interface ParsedScryptHash {
  n: number;
  r: number;
  p: number;
  salt: Buffer;
  expected: Buffer;
}

function parseStoredHash(stored: string): ParsedScryptHash | null {
  if (typeof stored !== 'string') return null;
  const parts = stored.split('$');
  let n = 16384; // legacy default
  let r = SCRYPT_R;
  let p = SCRYPT_P;
  let saltB64: string | undefined;
  let hashB64: string | undefined;

  if (parts.length === 3 && parts[0] === 'scrypt') {
    // Legacy format: scrypt$<salt>$<hash>
    [, saltB64, hashB64] = parts;
  } else if (parts.length === 6 && parts[0] === 'scrypt') {
    // Parameterized format: scrypt$<N>$<r>$<p>$<salt>$<hash>
    n = Number(parts[1]);
    r = Number(parts[2]);
    p = Number(parts[3]);
    saltB64 = parts[4];
    hashB64 = parts[5];
    if (
      !Number.isInteger(n) ||
      n < 1024 ||
      n > 131072 ||
      !Number.isInteger(r) ||
      r < 1 ||
      r > 16 ||
      !Number.isInteger(p) ||
      p < 1 ||
      p > 8
    ) {
      return null;
    }
  } else {
    return null;
  }

  if (!saltB64 || !hashB64) return null;
  try {
    const expected = Buffer.from(hashB64, 'base64');
    const salt = Buffer.from(saltB64, 'base64');
    if (expected.length === 0 || salt.length === 0) return null;
    return { n, r, p, salt, expected };
  } catch {
    return null;
  }
}

export function verifyPassword(password: string, stored: string): boolean {
  if (typeof password !== 'string' || password.length > MAX_PASSWORD_LENGTH) {
    return false;
  }
  const parsed = parseStoredHash(stored);
  if (!parsed) return false;
  try {
    const actual = scryptSync(password, parsed.salt, parsed.expected.length, {
      N: parsed.n,
      r: parsed.r,
      p: parsed.p,
      maxmem: scryptMaxmem(parsed.n, parsed.r),
    });
    return actual.length === parsed.expected.length && timingSafeEqual(actual, parsed.expected);
  } catch {
    return false;
  }
}

export function verifyPasswordAsync(password: string, stored: string): Promise<boolean> {
  if (typeof password !== 'string' || password.length > MAX_PASSWORD_LENGTH) {
    return Promise.resolve(false);
  }
  const parsed = parseStoredHash(stored);
  if (!parsed) return Promise.resolve(false);
  return new Promise((resolve) => {
    scrypt(
      password,
      parsed.salt,
      parsed.expected.length,
      { N: parsed.n, r: parsed.r, p: parsed.p, maxmem: scryptMaxmem(parsed.n, parsed.r) },
      (err, actual) => {
        if (err) {
          resolve(false);
          return;
        }
        resolve(actual.length === parsed.expected.length && timingSafeEqual(actual, parsed.expected));
      },
    );
  });
}

// Burns the same work as a real check so a missing username is not faster than a wrong password.
const DUMMY_HASH = hashPassword(randomBytes(16).toString('hex'));

export function burnVerify(password: string): void {
  const safe = typeof password === 'string' ? password.slice(0, MAX_PASSWORD_LENGTH) : '';
  verifyPassword(safe, DUMMY_HASH);
}

export function burnVerifyAsync(password: string): Promise<boolean> {
  const safe = typeof password === 'string' ? password.slice(0, MAX_PASSWORD_LENGTH) : '';
  return verifyPasswordAsync(safe, DUMMY_HASH);
}

export function newSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

// Store only SHA-256 hashes of bearer session tokens in SQLite.
export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}
