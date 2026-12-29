import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPromptPayPayload, crc16Ccitt } from './promptpay.ts';

test('PromptPay mobile number with amount generates valid EMVCo payload and CRC', () => {
  const payload = buildPromptPayPayload('081-234-5678', 15050);
  assert.ok(payload.startsWith('000201010212'));
  assert.ok(payload.includes('A000000677010111'));
  assert.ok(payload.includes('01130066812345678'));
  assert.ok(payload.includes('5303764'));
  assert.ok(payload.includes('5406150.50'));
  assert.ok(payload.includes('5802TH'));
  const body = payload.slice(0, -4);
  const crc = payload.slice(-4);
  assert.equal(crc, crc16Ccitt(body));
});

test('PromptPay static QR without amount uses initiation method 11', () => {
  const payload = buildPromptPayPayload('0105500000000');
  assert.ok(payload.startsWith('000201010211'));
  assert.ok(payload.includes('02130105500000000'));
  assert.ok(!payload.includes('54'));
});

test('invalid PromptPay ID throws', () => {
  assert.throws(() => buildPromptPayPayload('12345'), RangeError);
  assert.throws(() => buildPromptPayPayload('0812345678', -100), RangeError);
});
