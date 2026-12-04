/**
 * First-boot auth: password hashing, migration from the old unsalted format,
 * validation rules and the seeded-password policy.
 *
 * Everything here is pure — no server, no filesystem — so these run on any
 * machine, including CI with no certbot/nginx.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  MIN_PASSWORD_LENGTH,
  hasControlChars,
  hashPassword,
  needsRehash,
  sha256,
  validateNewPassword,
  verifyPassword
} from '../auth.js';

/* ───────────────────────── hashing ───────────────────────── */

test('hashPassword produces the scrypt$salt$key format, never the password', () => {
  const hash = hashPassword('correct horse battery staple');
  assert.match(hash, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
  assert.ok(!hash.includes('correct horse'));
});

test('the same password hashes differently every time (random salt)', () => {
  const a = hashPassword('twelve chars minimum');
  const b = hashPassword('twelve chars minimum');
  assert.notEqual(a, b);
  assert.equal(verifyPassword('twelve chars minimum', a), true);
  assert.equal(verifyPassword('twelve chars minimum', b), true);
});

test('verifyPassword accepts the right password and rejects everything else', () => {
  const hash = hashPassword('s3cret-password-1');
  assert.equal(verifyPassword('s3cret-password-1', hash), true);
  assert.equal(verifyPassword('s3cret-password-2', hash), false);
  assert.equal(verifyPassword('', hash), false);
  assert.equal(verifyPassword(undefined, hash), false);
});

test('verifyPassword never throws on a malformed stored hash', () => {
  for (const bad of [null, undefined, '', 'scrypt$', 'scrypt$onlysalt', 'scrypt$a$b$c', 'deadbeef', 42]) {
    assert.equal(verifyPassword('anything', bad), false, String(bad));
  }
});

/* ───────────────── legacy hash migration ───────────────── */

test('an old unsalted sha256 hash still verifies', () => {
  const legacy = crypto.createHash('sha256').update('old-password-123').digest('hex');
  assert.equal(verifyPassword('old-password-123', legacy), true);
  assert.equal(verifyPassword('wrong', legacy), false);
});

test('needsRehash is true for the old format and false for scrypt', () => {
  const legacy = sha256('something');
  assert.equal(needsRehash(legacy), true);
  assert.equal(needsRehash(hashPassword('something-long-enough')), false);
  assert.equal(needsRehash(''), false);
  assert.equal(needsRehash(null), false);
});

/* ─────────────────── new-password validation ─────────────────── */

test('validateNewPassword enforces the 12 character minimum', () => {
  assert.equal(MIN_PASSWORD_LENGTH, 12);
  assert.equal(validateNewPassword('short').ok, false);
  assert.equal(validateNewPassword('12345678901').ok, false); // 11
  assert.equal(validateNewPassword('123456789012').ok, true); // 12
});

test('validateNewPassword rejects empty, non-string and control characters', () => {
  for (const bad of ['', null, undefined, 12345]) {
    assert.equal(validateNewPassword(bad).ok, false, String(bad));
  }
  assert.equal(hasControlChars('abc\u0000def'), true);
  assert.equal(hasControlChars('abc\nnewline'), true);
  assert.equal(hasControlChars('pass word with spaces, symbols: !@#$%^&*()'), false);
  assert.equal(validateNewPassword('long-enough-but\u0007bell').ok, false);
});

test('validateNewPassword refuses reusing the current password', () => {
  assert.equal(validateNewPassword('same-password-123', 'same-password-123').ok, false);
  assert.equal(validateNewPassword('different-password-1', 'same-password-123').ok, true);
  // without a current password nothing is compared
  assert.equal(validateNewPassword('same-password-123').ok, true);
});

test('validation errors carry the field the UI must highlight', () => {
  assert.equal(validateNewPassword('short').field, 'newPassword');
  assert.equal(validateNewPassword('same-password-123', 'same-password-123').field, 'newPassword');
  assert.match(validateNewPassword('short').error, /at least 12 characters/);
});

/* ───────────────── generated seed password ───────────────── */

test('a generated first-boot password is long, URL-safe and changes per call', () => {
  const generate = () => crypto.randomBytes(18).toString('base64url');
  const a = generate();
  const b = generate();
  assert.equal(a.length, 24);
  assert.match(a, /^[A-Za-z0-9_-]+$/);
  assert.notEqual(a, b);
  // and it satisfies our own new-password rule, so the change screen accepts it
  assert.equal(validateNewPassword(a).ok, true);
});
