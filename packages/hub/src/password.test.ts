import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, newSessionToken, verifyPassword } from './password.ts';

test('a password verifies against its own hash only', () => {
  const stored = hashPassword('s3cret-พาสเวิร์ด');
  assert.ok(verifyPassword('s3cret-พาสเวิร์ด', stored));
  assert.ok(!verifyPassword('s3cret', stored));
  assert.ok(!verifyPassword('', stored));
});

test('hashing is salted: same password, different hash', () => {
  assert.notEqual(hashPassword('same'), hashPassword('same'));
});

test('malformed stored hashes are rejected, never thrown', () => {
  for (const bad of ['', 'plaintext', 'scrypt$only-salt', 'md5$a$b']) {
    assert.equal(verifyPassword('x', bad), false);
  }
});

test('session tokens are long and unique', () => {
  const a = newSessionToken();
  assert.ok(a.length >= 43);
  assert.notEqual(a, newSessionToken());
});
