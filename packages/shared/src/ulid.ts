// ULID: 10 chars of ms timestamp + 16 chars of randomness, Crockford base32.
// Monotonic within a process: same-millisecond calls increment the random part
// so ordering by id matches creation order.

const ENC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

let lastTime = -1;
let lastRand: number[] = [];

function randomDigits(): number[] {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b & 31);
}

function increment(digits: number[]): void {
  for (let i = digits.length - 1; i >= 0; i--) {
    if (digits[i]! < 31) {
      digits[i]!++;
      return;
    }
    digits[i] = 0;
  }
  throw new RangeError('ULID monotonic random overflow');
}

function encodeTime(ms: number): string {
  let out = '';
  let t = ms;
  for (let i = 0; i < 10; i++) {
    out = ENC[t % 32] + out;
    t = Math.floor(t / 32);
  }
  return out;
}

export function ulid(now: number = Date.now()): string {
  if (!Number.isSafeInteger(now) || now < 0 || now > 0xffffffffffff) {
    throw new RangeError(`invalid ULID timestamp: ${now}`);
  }
  if (now <= lastTime) {
    increment(lastRand);
  } else {
    lastTime = now;
    lastRand = randomDigits();
  }
  return encodeTime(lastTime) + lastRand.map((d) => ENC[d]).join('');
}

export function isUlid(s: unknown): s is string {
  return typeof s === 'string' && ULID_RE.test(s);
}
