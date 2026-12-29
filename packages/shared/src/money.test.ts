import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeTotals, formatBaht, resolvePercentDiscount, roundDiv } from './money.ts';

const VAT7 = { service_charge_rate_bp: 0, vat_rate_bp: 700 };

test('roundDiv rounds half up without floats', () => {
  assert.equal(roundDiv(350, 100), 4);
  assert.equal(roundDiv(349, 100), 3);
  assert.equal(roundDiv(0, 7), 0);
  assert.equal(roundDiv(155000000, 10700), 14486);
  assert.throws(() => roundDiv(1.5, 2), RangeError);
  assert.throws(() => roundDiv(1, 0), RangeError);
});

test('VAT is embedded in inclusive prices', () => {
  const t = computeTotals([{ qty: 1, unit_price_satang: 10000, modifiers: [] }], 0, VAT7);
  assert.deepEqual(t, {
    subtotal_satang: 10000,
    discount_satang: 0,
    service_charge_satang: 0,
    vat_satang: 654,
    total_satang: 10000,
  });
});

test('107 baht inclusive carries exactly 7 baht VAT', () => {
  const t = computeTotals([{ qty: 1, unit_price_satang: 10700, modifiers: [] }], 0, VAT7);
  assert.equal(t.vat_satang, 700);
  assert.equal(t.total_satang, 10700);
});

test('modifiers and qty multiply per line', () => {
  const t = computeTotals([{ qty: 2, unit_price_satang: 6000, modifiers: [{ price_delta_satang: 1000 }] }], 0, VAT7);
  assert.equal(t.subtotal_satang, 14000);
});

test('service charge applies after discount, VAT embedded in total', () => {
  const rates = { service_charge_rate_bp: 1000, vat_rate_bp: 700 };
  const t = computeTotals([{ qty: 1, unit_price_satang: 100000, modifiers: [] }], 10000, rates);
  assert.equal(t.service_charge_satang, 9000);
  assert.equal(t.total_satang, 99000);
  assert.equal(t.total_satang, t.subtotal_satang - t.discount_satang + t.service_charge_satang);
});

test('percent discount resolves to satang half-up', () => {
  assert.equal(resolvePercentDiscount(15500, 1000), 1550);
  assert.equal(resolvePercentDiscount(3333, 1500), 500);
});

test('discount cannot exceed subtotal', () => {
  assert.throws(() => computeTotals([{ qty: 1, unit_price_satang: 100, modifiers: [] }], 101, VAT7), RangeError);
});

test('formatBaht', () => {
  assert.equal(formatBaht(15500), '155');
  assert.equal(formatBaht(1014), '10.14');
  assert.equal(formatBaht(123456705), '1,234,567.05');
  assert.equal(formatBaht(-250), '-2.50');
});
