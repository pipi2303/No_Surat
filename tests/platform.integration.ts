// Run against a disposable localhost deployment with main operator and beta admin.
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { officeDate } from '../src/lib/letterDates.ts';

const { QA_PORT, QA_EMAIL, QA_MAIN_PASSWORD, QA_BETA_PASSWORD } = process.env;
if (!QA_PORT || !/^\d+$/.test(QA_PORT) || !QA_EMAIL || !QA_MAIN_PASSWORD || !QA_BETA_PASSWORD)
  throw new Error('Disposable QA credentials required');
const slug = 'test-' + randomUUID();
const email = 'new@example.org';
const password = randomUUID();
const term = {kind:'trial', until:officeDate()};
const company = { term, slug, name: 'PT Test', code: 'TST', adminName: 'Admin Test', email, plan: 'Starter' };
function client(tenant: string) {
  let token = '';
  async function api(path: string, data?: object, expected = 200, method = data ? 'POST' : 'GET') {
    const r = await fetch('http://127.0.0.1:' + QA_PORT + '/api/' + path, {
      method,
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        'X-Surat-Tenant': tenant,
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: JSON.stringify(data),
    });
    assert.equal(r.status, expected, path + ' HTTP ' + r.status);
    return r.json();
  }
  async function login(email: string, password: string) {
    token = (await api('auth/login', { email, password })).token;
  }
  return { api, login };
}
const owner = client('main'),
  beta = client('beta'),
  a = client(slug),
  b = client(slug);
await owner.login(QA_EMAIL, QA_MAIN_PASSWORD);
await beta.login(QA_EMAIL, QA_BETA_PASSWORD);
await beta.api('platform', undefined, 403);
await beta.api('platform', company, 403);
await owner.api('platform/main/status', { active: false, version: 0, reason: 'QA main' }, 403, 'PUT');
const invite = await owner.api('platform', company, 201);
await owner.api('platform', company, 409);
const path = 'platform/' + slug;
const status = (active: boolean, version: number, expected = 200) =>
  owner.api(path + '/status', { active, version, reason: 'QA change' }, expected, 'PUT');
const activate = 'auth/activate-admin';
const data = { token: invite.token, password, email };
await beta.api(activate, data, 400);
const result = await Promise.allSettled([a.api(activate, data), a.api(activate, data)]);
assert.equal(result.filter((r) => r.status === 'fulfilled').length, 1);
await a.api(activate, data, 400);
await a.login(email, password);
await a.api('platform', undefined, 403);
const master = await a.api('master-bundle');
assert.equal(master.companySettings.companyCode, 'TST');
const letter = await a.api(
  'letters',
  {
    category: 'OUTGOING',
    mode: 'REGISTER',
    letterDate: officeDate(),
    registrationDate: officeDate(),
    departmentId: master.departments[0].id,
    letterTypeId: master.letterTypes.find((t: any) => t.code === 'SK').id,
    classificationId: master.classifications[0].id,
    subject: 'QA private letter',
    summary: 'Testing',
    sender: 'QA',
    recipient: 'HR',
    destination: 'HR',
  },
  201,
);
const overview = await owner.api('platform');
const row = overview.find((r: any) => r.slug === slug);
assert.equal(row.plan, 'Starter');
assert.deepEqual(row.term,term);
const packagePath = 'subscriptions/' + slug;
const initial = await owner.api(packagePath);
const update = {plan:'Starter',limits:{},addons:[],blocked:[],revision:initial.revision};
await a.api(packagePath,{revision:initial.revision,disabled:[],term:null},400,'PUT');
await owner.api(packagePath,{...update,term:{...term,until:'2000-01-01'}},400,'PUT');
await owner.api('subscriptions/main',{...update,revision:(await owner.api('subscriptions/main')).revision,term},400,'PUT');
const saved = await owner.api(packagePath,update,200,'PUT');
assert.deepEqual(saved.policy.term,term);
await owner.api(packagePath,{...update,term:null},409,'PUT');
const converted = await owner.api(packagePath,{...update,revision:saved.revision,term:{...term,kind:'subscription'}},200,'PUT');
assert.equal(converted.policy.term.kind,'subscription');
assert.equal(row.usage.registrations, 1);
assert(!JSON.stringify(overview).includes(letter.subject));
const admins = await owner.api(path + '/admins');
const change = (active: boolean, expected = 200) =>
  owner.api(path + '/admins/' + admins.admins[0].id, { active, reason: 'QA admin' }, expected, 'PUT');
await change(false, 409);
await a.api(
  'users/' + admins.admins[0].id,
  { name: 'Admin Test', roleCode: 'STAFF', departmentId: null, isActive: true },
  409,
  'PUT',
);
const inviteTwo = { email: 'second@example.org', name: 'Second Admin' };
const issue = () => owner.api(path + '/invitations', inviteTwo, 201);
const revoked = await issue();
await owner.api(path + '/invitations', { email: inviteTwo.email, invitationId: revoked.id }, 200, 'DELETE');
await b.api(activate, { email: inviteTwo.email, password, token: revoked.token }, 400);
const old = await issue();
await owner.api(path + '/invitations', inviteTwo, 409);
const reissue = { ...inviteTwo, previous: old.id };
const second = await owner.api(path + '/invitations', reissue, 201);
assert.notEqual(second.id, old.id);
await owner.api(path + '/invitations', reissue, 409);
await owner.api(path + '/invitations', { email: inviteTwo.email, invitationId: old.id }, 409, 'DELETE');
await b.api(activate, { email: inviteTwo.email, password, token: old.token }, 400);
await b.api(activate, { email: inviteTwo.email, password, token: second.token });
await change(false);
await a.api('auth/me', undefined, 401);
await change(true);
await a.api('auth/me', undefined, 401);
await a.login(email, password);
const third = await owner.api(
  path + '/invitations',
  { name: 'Third admin', email: 'third@example.org' },
  201,
);
await status(false, 0);
await beta.api(path + '/history', undefined, 403);
const history = await owner.api(path + '/history');
assert.equal(history.items[0].action, 'SUSPEND_TENANT');
assert(history.items.some((item: any) => item.action === 'REISSUE_INVITE'));
for (const secret of [email, inviteTwo.email, third.email, third.token, letter.subject, letter.officialNumber, 'token_hash', 'passwordHash']) {
  assert(!JSON.stringify(history).includes(secret));
}
const older = await owner.api(path + '/history?before=' + history.items[0].id);
assert.deepEqual(older.items, history.items.slice(1));
await a.api('auth/me', undefined, 401);
await a.api('auth/login', { email, password }, 401);
await status(true, 0, 409);
await status(true, 1);
await a.api('auth/me', undefined, 401);
await b.api(activate, { email: third.email, password, token: third.token }, 400);
await a.login(email, password);
assert.equal((await a.api('letters/' + letter.id)).officialNumber, letter.officialNumber);
assert.equal((await owner.api(path + '/admins')).admins.length, 2);
await Promise.all([owner.api('auth/logout', {}), beta.api('auth/logout', {}), a.api('auth/logout', {})]);
console.log(
  'Platform onboarding, isolation, invitation lifecycle, last admin, session revocation, suspension and archive OK',
);
