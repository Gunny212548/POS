import { test } from 'node:test';
import assert from 'node:assert/strict';
import { businessDay } from './business-day.ts';

test('daytime is the calendar day', () => {
  assert.equal(businessDay(new Date('2026-09-13T12:00:00+07:00')), '2026-09-13');
});

test('01:30 belongs to the previous business day', () => {
  assert.equal(businessDay(new Date('2026-09-14T01:30:00+07:00')), '2026-09-13');
});

test('05:00 starts the new business day', () => {
  assert.equal(businessDay(new Date('2026-09-14T04:59:59+07:00')), '2026-09-13');
  assert.equal(businessDay(new Date('2026-09-14T05:00:00+07:00')), '2026-09-14');
});

test('uses Bangkok time regardless of the input offset', () => {
  assert.equal(businessDay(new Date('2026-09-13T18:30:00Z')), '2026-09-13');
  assert.equal(businessDay(new Date('2026-09-13T21:59:59Z')), '2026-09-13');
  assert.equal(businessDay(new Date('2026-09-13T22:00:00Z')), '2026-09-14');
});
