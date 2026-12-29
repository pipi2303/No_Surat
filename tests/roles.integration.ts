// Run only against a disposable main tenant with Enterprise enabled and seeded departments.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { officeDate } from '../src/lib/letterDates.ts';

const { QA_PORT, QA_EMAIL, QA_MAIN_PASSWORD } = process.env;
if (!QA_PORT || !/^\d+$/.test(QA_PORT) || !QA_EMAIL || !QA_MAIN_PASSWORD)
  throw Error('Disposable QA server required');

async function client(email: string, password: string) {
  let token = '';
  async function api(path: string, data?: object, expected = 200, method = data ? 'POST' : 'GET') {
    const headers = new Headers({ 'X-Surat-Tenant': 'main' });
    if (token) headers.set('Authorization', 'Bearer ' + token);
    if (data && !(data instanceof FormData)) headers.set('Content-Type', 'application/json');
    if (path === 'letters' && data) headers.set('Idempotency-Key', randomUUID());
    const r = await fetch('http://127.0.0.1:' + QA_PORT + '/api/' + path, {
      headers,
      method,
      redirect: 'error',
      body: data instanceof FormData ? data : JSON.stringify(data),
    });
    assert.equal(r.status, expected, method + ' ' + path + ' HTTP ' + r.status);
    return r.headers.get('content-type')?.includes('json') ? r.json() : r.text();
  }
  token = (await api('auth/login', { email, password })).token;
  return api;
}
const root = await client(QA_EMAIL, QA_MAIN_PASSWORD);
const master = await root('master-bundle');
const [dept, other] = master.departments;
async function account(roleCode: string, departmentId: number | null = null) {
  const email = randomUUID() + '@example.org',
    password = randomUUID();
  const user = await root('users', { name: 'Role QA', roleCode, departmentId, email, password }, 201);
  return { id: user.id, api: await client(email, password) };
}
const { api: staff, id } = await account('STAFF', dept.id);
const { api: auditor } = await account('AUDITOR');
const { api: ga } = await account('ADMIN_GA_HRD');
const subject = randomUUID();
function letter(level: string, departmentId = dept.id) {
  return {
    mode: 'DRAFT',
    category: 'OUTGOING',
    departmentId,
    letterTypeId: master.letterTypes[0].id,
    classificationId: master.classifications.find(
      (c: { confidentialityLevel: string }) => c.confidentialityLevel === level,
    ).id,
    letterDate: officeDate(),
    registrationDate: officeDate(),
    subject: subject + ' ' + level,
    summary: 'Uji akses',
    sender: 'QA',
    recipient: 'QA',
    destination: 'QA',
  };
}
const own = await staff('letters', letter('PUBLIC'), 201);
const remote = await ga('letters', letter('INTERNAL', other.id), 201);
const secret = await ga('letters', letter('CONFIDENTIAL'), 201);
const strict = await root('letters', letter('STRICTLY_CONFIDENTIAL'), 201);
await staff('letters', letter('CONFIDENTIAL'), 403);
await staff('letters/' + remote.id, undefined, 403);
await auditor('letters/' + remote.id);
await auditor('letters', letter('PUBLIC'), 403);
for (const api of [staff, auditor, ga]) {
  await api('system/run-tests', {}, 403);
  await api('company-settings', {}, 403, 'PUT');
  await api('users', {}, 403);
}
await root('company-settings', {}, 400, 'PUT');
for (const api of [staff, auditor]) {
  for (const kind of ['csv', 'excel', 'json', 'print']) await api('output/' + kind, undefined, 403);
  const me = (await api('auth/me')).user;
  assert(!me.permissions.includes('report:export'));
  assert(me.permissions.includes('report:view'));
  for (const item of [secret, strict]) await api('letters/' + item.id, undefined, api === staff ? 403 : 404);
  for (const path of ['letters?search=' + subject, 'reports', 'dashboard?year=ALL']) {
    const raw = JSON.stringify(await api(path));
    assert(!raw.includes(subject + ' CONFIDENTIAL') && !raw.includes(subject + ' STRICTLY_CONFIDENTIAL'));
  }
  const list = await api('letters?search=' + subject);
  assert.equal(list.total, api === staff ? 1 : 2);
  const detail = await api('letters/' + own.id);
  assert(
    detail.historyLogs.every((log: any) => !log.afterValueJson && !log.beforeValueJson && !log.metadataJson),
  );
}
await staff('audit-logs', undefined, 403);
const logs = (await auditor('audit-logs')).items;
assert(
  logs.length &&
    logs.every(
      (l: any) =>
        l.description === 'Ringkasan aktivitas' &&
        !l.afterValueJson &&
        !l.beforeValueJson &&
        !l.metadataJson &&
        !l.reason,
    ),
);
await ga('output/excel');
await ga('letters/' + secret.id);
function file() {
  const data = new FormData();
  data.append('file', new Blob(['%PDF-1.4\nstartxref\n0\n%%EOF'], { type: 'application/pdf' }), 'role.pdf');
  return data;
}
const hidden = await ga('letters/' + secret.id + '/attachments', file(), 201);
await auditor('attachments/' + hidden.id + '/download', undefined, 404);
const att = await staff('letters/' + own.id + '/attachments', file(), 201);
await auditor('attachments/' + att.id + '/download');
for (const api of [staff, auditor]) await api('attachments/' + att.id, undefined, 403, 'DELETE');
await ga('attachments/' + att.id, undefined, 200, 'DELETE');
await root(
  'users/' + id,
  { name: 'Role QA', roleCode: 'STAFF', departmentId: other.id, isActive: true },
  200,
  'PUT',
);
await staff('auth/me', undefined, 401);
console.log('Role boundaries, redaction, exports, attachments and session revocation OK');
