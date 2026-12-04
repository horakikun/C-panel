/**
 * Admin password hashing for the panel.
 *
 * Kept in its own module so the API and the unit tests share exactly one
 * implementation. Passwords are stored as:
 *
 *     scrypt$<hex salt>$<hex derived key>
 *
 * Older installations used a bare, unsalted SHA-256 hex digest. Those hashes
 * still verify (so an existing install keeps working), and they are re-hashed
 * with scrypt the next time the password is used — see `needsRehash()`.
 */
import crypto from 'node:crypto';

export const SCRYPT_PREFIX = 'scrypt$';
export const KEY_LENGTH = 64;
export const SALT_BYTES = 16;
export const MIN_PASSWORD_LENGTH = 12;

/** Reject control characters — a password never needs a NUL or a newline. */
export const hasControlChars = (value) => /[\u0000-\u001f\u007f]/.test(String(value ?? ''));

/** Hash a new password with a fresh random salt. */
export function hashPassword(password) {
  const salt = crypto.randomBytes(SALT_BYTES).toString('hex');
  const key = crypto.scryptSync(String(password ?? ''), salt, KEY_LENGTH).toString('hex');
  return `${SCRYPT_PREFIX}${salt}$${key}`;
}

/** Legacy (pre-scrypt) hash format: unsalted sha256 hex. */
export const sha256 = (value) => crypto.createHash('sha256').update(String(value ?? '')).digest('hex');

/** True when a stored hash is the old unsalted SHA-256 digest. */
export function needsRehash(stored) {
  return typeof stored === 'string' && stored.length > 0 && !stored.startsWith(SCRYPT_PREFIX);
}

/**
 * Constant-time verification. Never throws for malformed input — a corrupt or
 * missing hash simply does not verify.
 */
export function verifyPassword(password, stored) {
  if (typeof stored !== 'string' || stored.length === 0) return false;
  if (stored.startsWith(SCRYPT_PREFIX)) {
    const parts = stored.slice(SCRYPT_PREFIX.length).split('$');
    if (parts.length !== 2) return false;
    const [salt, hex] = parts;
    let expected;
    try {
      expected = Buffer.from(hex, 'hex');
    } catch {
      return false;
    }
    if (expected.length !== KEY_LENGTH) return false;
    const actual = crypto.scryptSync(String(password ?? ''), salt, KEY_LENGTH);
    return crypto.timingSafeEqual(expected, actual);
  }
  const actual = Buffer.from(sha256(password), 'hex');
  let expected;
  try {
    expected = Buffer.from(stored, 'hex');
  } catch {
    return false;
  }
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

/**
 * Validation for a *new* password. Returns `{ ok, error, field }` so the route
 * can answer with a stable message and the UI can highlight the right input.
 */
export function validateNewPassword(password, currentPassword = null) {
  if (typeof password !== 'string' || password.length === 0) {
    return { ok: false, error: 'Enter a new password', field: 'newPassword' };
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return { ok: false, error: `New password must be at least ${MIN_PASSWORD_LENGTH} characters`, field: 'newPassword' };
  }
  if (hasControlChars(password)) {
    return { ok: false, error: 'New password must not contain control characters', field: 'newPassword' };
  }
  if (currentPassword !== null && password === currentPassword) {
    return { ok: false, error: 'Choose a password different from the current one', field: 'newPassword' };
  }
  return { ok: true, error: null, field: null };
}
