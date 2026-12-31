import test from 'node:test';
import assert from 'node:assert/strict';
import { withTenant } from '../src/db/tenancy.ts';
import { defaultPolicy, evaluate } from '../src/lib/plans.ts';
import { emailFactor, usesEmailOtp, validateOwnerOtp } from '../src/lib/emailOtp.ts';

test('email OTP isolates tenant, account, purpose, attempts, expiry and replay', async t => {
  const user = { uid: 'admin', isDemo: false, roleCode: 'SUPER_ADMIN', passwordHash: 'test', email: 'pinus.admin888@gmail.com' };
  const tenant = { id: 1, slug: 'main', features: evaluate(defaultPolicy()).enabled };
  const env = process.env;
  t.after(() => { process.env = env; });
  process.env = { APP_URL: 'https://example.org', RESET_MAIL_PROVIDER: 'resend', RESET_EMAIL_FROM: 'test@example.org' };
  let time = Date.now();
  t.mock.method(Date, 'now', () => time);
  assert.doesNotThrow(() => validateOwnerOtp());
  process.env.OWNER_EMAIL_OTP = 'true';
  assert.throws(() => validateOwnerOtp());
  process.env.PLATFORM_OWNER_UID = user.uid;
  assert.throws(() => validateOwnerOtp());
  const codes: string[] = [];
  const send = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const message = JSON.parse(String(init.body));
    assert.deepEqual(message.to, [user.email]);
    codes.push(message.text.match(/\b[0-9]{6}\b/)[0]);
    return new Response(null, {status: 200});
  });
  await withTenant({...tenant, id: 2, slug: 'other'}, async () => {
    assert.equal(await emailFactor(user, 'login'), 'unavailable');
  });
  await withTenant(tenant, async () => {
    assert(!usesEmailOtp({...user, email: 'other@example.org'}));
    assert(!usesEmailOtp({...user, uid: 'other-admin'}));
    assert(!usesEmailOtp({...user, roleCode: 'STAFF'}));
    assert.equal(await emailFactor(user, 'login'), 'unavailable');
    process.env.RESEND_API_KEY = 'test';
    assert.doesNotThrow(() => validateOwnerOtp());
    assert.equal(await emailFactor(user, 'login'), 'email');
    assert.equal(await emailFactor(user, 'login'), 'email');
    assert.equal(codes.length, 1);
    assert.equal(await emailFactor(user, 'password', codes[0]), 'invalid');
    assert.equal(await emailFactor(user, 'login', codes[0]), 'verified');
    assert.equal(await emailFactor(user, 'login', codes[0]), 'invalid');
    await emailFactor(user, 'login');
    time += 300000;
    assert.equal(await emailFactor(user, 'login', codes[1]), 'invalid');
    await emailFactor(user, 'login');
    for (let i=1; i<=5; i++) assert.equal(await emailFactor(user, 'login', 'bad'), i===5 ? 'blocked' : 'invalid');
    assert.equal(await emailFactor(user, 'login', codes[2]), 'blocked');
    send.mock.mockImplementation(async () => new Response(null, { status: 503 }));
    assert.equal(await emailFactor(user, 'password'), 'unavailable');
  });
});
