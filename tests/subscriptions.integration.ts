// Run on disposable main and beta only. Requires PLATFORM_OWNER_UID for main's password admin.
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { officeDate } from '../src/lib/letterDates.ts';
import { type Settings } from '../src/lib/plans.ts';

const { QA_PORT, QA_EMAIL, QA_MAIN_PASSWORD, QA_BETA_PASSWORD } = process.env;
if (!QA_PORT || !/^\d+$/.test(QA_PORT) || !QA_EMAIL || !QA_MAIN_PASSWORD || !QA_BETA_PASSWORD)
  throw new Error('QA credentials required');
async function client(slug: string, password: string) {
  let token = '';
  async function send(path: string, body?: object, method = body ? 'POST' : 'GET') {
    const headers = new Headers({ 'X-Surat-Tenant': slug, Authorization: 'Bearer ' + token });
    if (!(body instanceof FormData)) headers.set('Content-Type','application/json');
    return fetch('http://127.0.0.1:' + QA_PORT + '/api/' + path, {
      method, headers, redirect: 'error', body: body instanceof FormData ? body : JSON.stringify(body),
    });
  }
  async function api(path: string, body?: object, expected = 200, method?: string) {
    const response = await send(path, body, method);
    assert.equal(response.status, expected, path + ' HTTP ' + response.status);
    return response.headers.get('content-type')?.includes('json') ? response.json() : response.text();
  }
  token = (await api('auth/login', { email: QA_EMAIL, password })).token;
  return { api, send };
}
const owner = await client('main', QA_MAIN_PASSWORD);
const beta = await client('beta', QA_BETA_PASSWORD);
const target = 'subscriptions/beta';
assert.equal((await owner.api('subscriptions')).operator, true);
assert.deepEqual((await beta.api('subscriptions')).slugs, ['beta']);
await beta.api('subscriptions/main', undefined, 403);
let state: Settings = await owner.api(target);
const previous = state.policy;
const update = async (plan: string, changes = {}) => {
  const body = { revision: state.revision, plan, limits: {}, addons: [], blocked: [], ...changes };
  state = await owner.api(target, body, 200, 'PUT');
  return body;
};
const master = await beta.api('master-bundle');
const letter = { mode: 'REGISTER', category: 'OUTGOING', departmentId: master.departments.find((d:any) => d.code === 'HRD').id,
  classificationId: master.classifications[0].id, letterTypeId: master.letterTypes.find((t:any) => t.code === 'SK').id,
  letterDate: officeDate(), registrationDate: officeDate(), subject: 'Test limit', sender: 'QA', recipient: 'HR',
  destination: 'HR', summary: 'Quota test' };
const upload = () => {
  const file = new FormData();
  file.append('file', new Blob(['%PDF-1.4\nstartxref\n0\n%%EOF'], { type:'application/pdf' }), 'qa.pdf');
  return file;
};
try {
  const stale = await update('Enterprise');
  await owner.api(target, stale, 409, 'PUT');
  await beta.api(target, { ...stale, revision: state.revision }, 400, 'PUT');
  const old = await beta.api('letters', { ...letter, mode: 'DRAFT', category: 'INTERNAL' }, 201);
  const attachment = await beta.api('letters/' + old.id + '/attachments', upload(), 201);
  const { users, departments, registrations } = state.usage;
  const limits = { users, departments, registrations: registrations + 1, storage: 0 };
  await update('Starter', { limits });
  await beta.api('letters/' + old.id);
  await beta.api('letters/' + old.id + '/register', {}, 403);
  await beta.api('letters/' + old.id + '/cancel', { reason: 'Uji pembatalan' }, 403);
  await beta.api('attachments/' + attachment.id + '/download');
  await beta.api('attachments/' + attachment.id, undefined, 403, 'DELETE');
  await beta.api('output/excel?report=1', undefined, 403);
  await beta.api('audit-logs', undefined, 403);
  await beta.api('departments', { code:'XYZ', name:'Test department', description:'Test' }, 409);
  await beta.api('users', { name:'Test', email: randomUUID()+'@example.org', password: randomUUID(),
    roleCode:'STAFF', departmentId: letter.departmentId }, 409);
  const results = await Promise.all(Array.from({ length:5 }, () => beta.send('letters', letter)));
  assert.deepEqual(results.map(r => r.status).sort(), [201,409,409,409,409]);
  const registered = await results.find(r => r.status === 201)!.json();
  await beta.api('letters/' + registered.id + '/cancel',{ reason:'Uji kuota setelah pembatalan' });
  await beta.api('letters', letter, 409);
  await update('Starter', { addons: ['INTERNAL','excel','attachments'], limits });
  await beta.api('output/excel?report=1');
  await beta.api('letters/' + old.id + '/attachments', upload(), 409);
  await beta.api('attachments/' + attachment.id, undefined, 200, 'DELETE');
  state = await beta.api(target, { revision: state.revision, disabled: ['reports'] }, 200, 'PUT');
  await beta.api('reports', undefined, 403);
  await owner.api('reports');
  state = await beta.api(target, { revision: state.revision, disabled: [] }, 200, 'PUT');
  await beta.api('reports');
  assert.equal(state.usage.registrations, registrations + 1);
  console.log('Quotas, concurrency, downgrade, archive, add-ons, revisions and tenant preferences OK');
} finally {
  state = await owner.api(target);
  const { plan, limits, addons, blocked } = previous;
  await update(plan, { limits, addons, blocked });
  await beta.api(target, { revision: state.revision, disabled: previous.disabled }, 200, 'PUT');
  await Promise.all([owner.api('auth/logout', {}),beta.api('auth/logout', {})]);
}
