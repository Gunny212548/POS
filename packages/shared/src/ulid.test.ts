import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isUlid, ulid } from './ulid.ts';

test('shape', () => {
  const id = ulid();
  assert.equal(id.length, 26);
  assert.ok(isUlid(id));
  assert.ok(!isUlid('not-a-ulid'));
});

test('monotonic within the same millisecond', () => {
  const t = 1_800_000_000_000;
  const a = ulid(t);
  const b = ulid(t);
  const c = ulid(t);
  assert.ok(a < b && b < c);
  assert.equal(a.slice(0, 10), c.slice(0, 10));
});

test('later time sorts after', () => {
  const a = ulid(1_800_000_000_000);
  const b = ulid(1_800_000_000_001);
  assert.ok(a < b);
});
