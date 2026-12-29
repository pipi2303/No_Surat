import test from 'node:test';
import assert from 'node:assert/strict';
import { mandatory, recoveryCodes, validateMfaConfig } from '../src/lib/mfa.ts';
import { newPassword } from '../src/lib/passwordPolicy.ts';
import { randomBytes } from 'node:crypto';

test('administrator enrollment policy and missing key handling', () => {
  const env = process.env;
  try {
    process.env = { ...env, MFA_REQUIRE_ADMINS: 'true', MFA_ENCRYPTION_KEY: '' };
    assert.throws(validateMfaConfig);
    process.env.MFA_ENCRYPTION_KEY = randomBytes(32).toString('hex');
    validateMfaConfig();
    const admin = { uid: 'test', email: 'test@example.org', isDemo: false, roleCode: 'SUPER_ADMIN' };
    assert(mandatory(admin));
    assert(!mandatory({ ...admin, roleCode: 'STAFF' }));
    assert(!mandatory({ ...admin, isDemo: true }));
  } finally {
    process.env = env;
  }
});
test('recovery codes are distinct and stored as hashes', () => {
  const { codes, hashes } = recoveryCodes();
  assert.equal(new Set(codes).size, 8);
  assert.equal(JSON.parse(hashes).length, 8);
  for (const code of codes) assert(!hashes.includes(code.replaceAll('-', '')));
});
test('new password boundaries are enforced on actual content', () => {
  assert(!newPassword.safeParse('short         ').success);
  assert(!newPassword.safeParse('x'.repeat(129)).success);
  assert(newPassword.safeParse('x'.repeat(12)).success);
});
