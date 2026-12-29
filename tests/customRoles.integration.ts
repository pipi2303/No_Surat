// Run only against a disposable main tenant with Enterprise enabled and seeded departments.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { officeDate } from '../src/lib/letterDates.ts';

const { QA_PORT, QA_EMAIL, QA_MAIN_PASSWORD } = process.env;
if (!QA_PORT || !/^\d+$/.test(QA_PORT) || !QA_EMAIL || !QA_MAIN_PASSWORD)
  throw Error('Disposable QA server required');

async function client(email: string, password: string, slug = 'main') {
  let token = '';
  async function api(path: string, data?: object, expected = 200, method = data ? 'POST' : 'GET') {
    const headers = new Headers({ 'X-Surat-Tenant': slug });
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
const beta = await client(QA_EMAIL, process.env.QA_BETA_PASSWORD!, 'beta');
const name = 'Draft ' + randomUUID();
const spec = { name, base: 'STAFF', grants: ['letter:create'] };
const role = await root('custom-roles', spec, 201);
await root('custom-roles', { ...spec, name: name.toUpperCase() }, 409);
await root('custom-roles', { ...spec, base: 'SUPER_ADMIN' }, 400);
await root('custom-roles', { ...spec, grants: ['master:manage'] }, 400);
const path = 'custom-roles/' + role.id;
const change = { ...spec, revision: 1, grants: ['report:view'] };
await beta(path, change, 404, 'PUT');
assert(!(await beta('users')).customRoles.some((r: any) => r.id === role.id));
const email = randomUUID() + '@example.org',
  password = randomUUID();
const member = {
  name: 'Petugas QA',
  email,
  password,
  roleCode: 'STAFF',
  departmentId: dept.id,
  customRoleId: role.id,
  isActive: true,
};
await beta('users', { ...member, departmentId: (await beta('master-bundle')).departments[0].id }, 400);
await root('users', { ...member, roleCode: 'ADMIN_GA_HRD' }, 400);
const user = await root('users', member, 201);
const clerk = await client(email, password);
assert.equal((await clerk('auth/me')).user.customRoleName, name);
await clerk('custom-roles', spec, 403);
await clerk('reports', undefined, 403);
await root(path, { revision: 1 }, 409, 'DELETE');
const payload = {
  mode: 'DRAFT',
  category: 'OUTGOING',
  departmentId: dept.id,
  letterTypeId: master.letterTypes[0].id,
  classificationId: master.classifications.find((c: any) => c.confidentialityLevel === 'PUBLIC').id,
  letterDate: officeDate(),
  registrationDate: officeDate(),
  subject: 'Surat QA',
  sender: 'QA',
  recipient: 'QA',
  destination: 'QA',
  summary: 'Kontrol izin',
};
const draft = await clerk('letters', payload, 201);
await clerk('letters', { ...payload, mode: 'REGISTER' }, 403);
await clerk('letters/' + draft.id + '/register', {}, 403);
await clerk('letters/' + draft.id, {}, 403, 'PUT');
await clerk('letters/' + draft.id + '/attachments', {}, 403);
await root(path, change, 200, 'PUT');
await root(path, change, 409, 'PUT');
await clerk('auth/me', undefined, 401);
const updated = await client(email, password);
await updated('reports');
await updated('letters', payload, 403);
await root('users/' + user.id, { ...member, customRoleId: null }, 200, 'PUT');
await updated('auth/me', undefined, 401);
await root(path, { revision: 2 }, 200, 'DELETE');
assert(!(await root('users')).customRoles.some((r: any) => r.id === role.id));
const limited = await root(
  'custom-roles',
  { name: 'Monitor ' + randomUUID(), base: 'ADMIN_GA_HRD', grants: [] },
  201,
);
await root('users/' + user.id, { ...member, roleCode: 'ADMIN_GA_HRD', customRoleId: limited.id }, 200, 'PUT');
const monitor = await client(email, password);
for (const p of ['users', 'audit-logs', 'reports', 'output/excel']) await monitor(p, undefined, 403);
await monitor('departments', {}, 403);
assert.deepEqual((await monitor('dashboard')).recentAudits, []);
console.log('Custom role CRUD, assignment, scope, session and tenant isolation OK');
