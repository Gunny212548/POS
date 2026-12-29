import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeQrMatrix } from './qr.ts';
import { buildPromptPayPayload } from './promptpay.ts';

test('encodes PromptPay payload into a square QR matrix with finder patterns', () => {
  const payload = buildPromptPayPayload('0812345678', 25000);
  const m = encodeQrMatrix(payload);
  assert.ok(m.length >= 21);
  assert.equal(m.length, m[0]!.length);
  // Top-left 7x7 finder border is all dark
  for (let i = 0; i < 7; i++) {
    assert.equal(m[0]![i], true);
    assert.equal(m[6]![i], true);
    assert.equal(m[i]![0], true);
    assert.equal(m[i]![6], true);
  }
  // Dark module at (size - 8, 8)
  assert.equal(m[m.length - 8]![8], true);
});
