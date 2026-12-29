// Creates records. Run only against two disposable companies with matching starter data.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { officeDate } from '../src/lib/letterDates.ts';

const { QA_PORT, QA_MAIN_PASSWORD, QA_BETA_PASSWORD, QA_EMAIL } = process.env;
if (!QA_PORT || !/^\d+$/.test(QA_PORT) || !QA_MAIN_PASSWORD || !QA_BETA_PASSWORD || !QA_EMAIL)
  throw new Error('Disposable server and QA credentials required.');
const key = randomUUID();
async function request(slug: string, token: string, path: string, body?: object, status = 200, method = body ? 'POST' : 'GET') {
  const headers = new Headers({ 'X-Surat-Tenant': slug });
  if (token) headers.set('Authorization', 'Bearer ' + token);
  if (path === 'letters' && body) headers.set('Idempotency-Key', key);
  if (body && !(body instanceof FormData)) headers.set('Content-Type','application/json');
  const res = await fetch('http://127.0.0.1:' + QA_PORT + '/api/' + path, {
    headers, method, redirect: 'error', body: body instanceof FormData ? body : JSON.stringify(body),
  });
  assert.equal(res.status, status, slug + ' ' + path + ' HTTP ' + res.status);
  return res.headers.get('content-type')?.includes('json') ? res.json() : res.text();
}
async function login(slug: string, password: string) {
  const { token } = await request(slug, '', 'auth/login', { email: QA_EMAIL, password });
  const api = request.bind(null, slug, token);
  const { user } = await api('auth/me');
  assert.equal(user.tenant.slug, slug);
  const master = await api('master-bundle');
  const before = (await api('letters')).total;
  const payload = {
    category: 'OUTGOING', mode: 'REGISTER', letterDate: officeDate(), registrationDate: officeDate(),
    departmentId: master.departments.find((d: any) => d.code === 'HRD').id,
    classificationId: master.classifications[0].id, letterTypeId: master.letterTypes.find((t: any) => t.code === 'SK').id,
    subject: 'Test ' + slug + key, summary: 'Uji isolasi', sender: 'QA', recipient: 'HR', destination: 'HR',
  };
  return { slug, token, api, user, master, payload, before };
}
const [a, b] = await Promise.all([login('main', QA_MAIN_PASSWORD), login('beta', QA_BETA_PASSWORD)]);
assert.notEqual(a.user.tenant.id, b.user.tenant.id);
console.log('Existing letters', a.before, b.before);
const [first, second] = await Promise.all([a,b].map(t => t.api('letters', t.payload, 201)));
assert.equal(first.officialNumber, second.officialNumber);
assert.notEqual(first.id, second.id);

for (const [own, other, ownLetter, foreign] of [[a,b,first,second],[b,a,second,first]] as const) {
  await request(other.slug, own.token, 'auth/me', undefined, 401);
  await own.api('letters/' + foreign.id, undefined, 404);
  await own.api('users', { name: 'Test', roleCode: 'STAFF', email: key + '@example.org',
    password: randomUUID(), departmentId: other.payload.departmentId }, 400);
  const { users } = await own.api('users');
  assert(!users.some((u: any) => u.uid === other.user.uid));
  assert.equal((await own.api('letters?tenantId=' + other.user.tenant.id)).total, own.before + 1);
  assert.equal((await own.api('letters', own.payload, 201)).id, ownLetter.id);
  assert.equal((await own.api('letters')).total, own.before + 1);
  assert.equal((await own.api('dashboard?year=ALL')).kpis.totalLetters, own.before + 1);
  assert((await own.api('reports')).letters.every((l: any) => l.tenantId === own.user.tenant.id));
  assert((await own.api('audit-logs')).items.every((l: any) => l.tenantId === own.user.tenant.id));
  const file = new FormData();
  file.append('file', new Blob(['%PDF-1.4\nstartxref\n0\n%%EOF'], { type:'application/pdf' }), 'qa.pdf');
  const att = await own.api('letters/' + ownLetter.id + '/attachments', file, 201);
  const path = 'attachments/' + att.id;
  await other.api(path + '/download', undefined, 404);
  await other.api(path, undefined, 404, 'DELETE');
  assert.match(await own.api(path + '/download'), /^%PDF/);
  await own.api(path, undefined, 200, 'DELETE');
}
await Promise.all(Array.from({ length: 32 }, async (_, i) => {
  const t = i % 2 ? a : b;
  assert.equal((await t.api('master-bundle')).companySettings.tenantId, t.user.tenant.id);
}));
await Promise.all([a.api('auth/logout', {}), b.api('auth/logout', {})]);
console.log('Tenant isolation OK', first.officialNumber);
