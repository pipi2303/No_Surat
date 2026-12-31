// Disposable localhost only. Enrolls MFA on a fresh main tenant and creates a staff account.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { TOTP } from 'otpauth';

const { QA_EMAIL: email, QA_MAIN_PASSWORD: password, QA_PORT, QA_BETA_PASSWORD } = process.env;
if (!QA_PORT || !/^\d+$/.test(QA_PORT) || !email || !password || !QA_BETA_PASSWORD)
  throw Error('Provide disposable QA credentials');
async function api(path: string, body?: object, token = '', expected = 200, slug = 'main') {
  const r = await fetch('http://127.0.0.1:' + QA_PORT + '/api/' + path, {
    method: body ? 'POST' : 'GET',
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      'X-Surat-Tenant': slug,
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: JSON.stringify(body),
  });
  assert.equal(r.status, expected, path + ' returned ' + r.status);
  return r.json();
}
const login = (extra = {}, status = 200) => api('auth/login', { email, password, ...extra }, '', status);
const first = await login({}, 202);
assert(first.challenge === 'setup' && !first.token);
const { ticket, secret } = first.setup;
const code = new TOTP({ secret }).generate();
await api('auth/login', { ticket, code, email, password: QA_BETA_PASSWORD }, '', 401, 'beta');
const enrolled = await login({ ticket, code });
assert.equal(enrolled.codes.length, 8);
assert.equal((await login({}, 202)).challenge, 'required');
await login({ code }, 401);
const [a, b] = enrolled.codes;
const other = await login({ code: a });
await login({ code: a }, 401);
const main = enrolled.token;
const failedMfa = await api('audit-logs?action=MFA_FAILED', undefined, main);
assert(failedMfa.total >= 1);
for (const value of [secret,a,b,main,password]) assert(!JSON.stringify(failedMfa).includes(value));
const status = await api('security', undefined, main);
assert(status.enabled && status.mandatory);
assert.equal(status.remaining, 7);
assert.equal(status.sessions.length, 2);
assert(!JSON.stringify(status).includes(secret));
await api('security/change', { action: 'disable', password, code: b }, main, 403);
const target = status.sessions.find((s: any) => !s.current);
await api('security/revoke', { id: target.id }, main);
await api('auth/me', undefined, other.token, 401);
const staffEmail = randomUUID() + '@example.org';
const departmentId = (await api('master-bundle', undefined, main)).departments[0].id;
await api(
  'users',
  { name: 'QA Security', email: staffEmail, password, roleCode: 'STAFF', departmentId },
  main,
  201,
);
const staff = (await api('auth/login', { email: staffEmail, password })).token;
assert.equal(
  (await api('security/revoke', { id: status.sessions.find((s: any) => s.current).id }, staff)).count,
  0,
);
const nextPass = randomUUID();
const staffSetup = (await api('security/change', { action: 'setup', password }, staff)).setup;
const enabled = await api(
  'security/change',
  {
    action: 'enable',
    password,
    ticket: staffSetup.ticket,
    newCode: new TOTP({ secret: staffSetup.secret }).generate(),
  },
  staff,
);
await api('auth/me', undefined, staff, 401);
const staff2 = (await api('auth/login', { email: staffEmail, password, code: enabled.codes[0] })).token;
await api(
  'security/change',
  { action: 'password', password, newPassword: nextPass, code: enabled.codes[1] },
  staff2,
);
await api('auth/me', undefined, staff2, 401);
await api('auth/login', { email: staffEmail, password }, '', 401);
const staff3 = (await api('auth/login', { email: staffEmail, password: nextPass, code: enabled.codes[2] }))
  .token;
await api('security/change', { action: 'disable', password: nextPass, code: enabled.codes[3] }, staff3);
await api('auth/login', { email: staffEmail, password: nextPass });
const renewed = await api('security/change', { action: 'codes', password, code: b }, main);
await api('auth/me', undefined, main, 401);
await login({ code: enrolled.codes[2] }, 401);
const session = await login({ code: renewed.codes[0] });
assert((await api('auth/me', undefined, session.token)).user.platformOperator);
console.log(
  'MFA enrollment, replay, recovery, account revocation, password change and tenant isolation passed',
);
