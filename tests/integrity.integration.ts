// Only for disposable starter tenants. Run via python3 tests/run_integrity.py.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { officeYear } from '../src/lib/letterDates.ts';

const { QA_PORT, QA_MAIN_PASSWORD, QA_EMAIL, QA_INTEGRITY } = process.env;
if (!QA_PORT || !/^\d+$/.test(QA_PORT) || !QA_MAIN_PASSWORD || !QA_EMAIL || QA_INTEGRITY !== 'disposable')
  throw Error('Disposable test environment required');
let token = '';
async function api(path: string, body?: object, key = randomUUID() as string, method = body ? 'POST' : 'GET') {
  const res = await fetch('http://127.0.0.1:' + QA_PORT + '/api/' + path, {
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key,
      ...(token ? {Authorization: 'Bearer ' + token} : {}) },
    method, redirect: 'error', body: JSON.stringify(body),
  });
  return {status: res.status, data: await res.json()};
}
token = (await api('auth/login', {email:QA_EMAIL, password:QA_MAIN_PASSWORD})).data.token;
assert(token);
const master = (await api('master-bundle')).data;
const year = officeYear() + 1;
const payload = {
  category:'OUTGOING', mode:'REGISTER', departmentId:master.departments[0].id,
  classificationId:master.classifications[0].id, letterTypeId:master.letterTypes[0].id,
  subject:'Integrity QA', summary:'Transaction QA', sender:'QA', recipient:'HR', destination:'HR',
  letterDate:year + '-12-31', registrationDate:year + '-12-31',
};
async function register(changes = {}, key = randomUUID() as string) {
  const result = await api('letters', {...payload, ...changes}, key);
  assert.equal(result.status, 201, result.data.error);
  return result.data;
}
const invalid = {...payload,letterTypeId:master.letterTypes.find((t:any)=>t.code==='SM').id};
assert.equal((await api('numbering/preview',invalid)).status,400);
assert.equal((await api('letters',invalid)).status,400);
assert.equal((await api('numbering/preview',payload)).data.nextSequence,1);
const same = randomUUID();
const repeats = await Promise.all(Array.from({length:10}, () => register({}, same)));
assert.equal(new Set(repeats.map(r => r.id)).size, 1);
const first = repeats[0];
assert.equal(first.sequenceNumber, 1);
assert.equal((await api('letters', {...payload,subject:'Different payload'}, same)).status, 409);
const batch = await Promise.all(Array.from({length:20}, (_, i) => register({subject:'Parallel ' + i})));
assert.deepEqual(batch.map(r => r.sequenceNumber).sort((a,b) => a-b), Array.from({length:20}, (_,i)=>i+2));
assert.equal(new Set(batch.map(r => r.officialNumber)).size, 20);
assert.equal(new Set(batch.map(r => r.letterCode)).size, 20);
const draft = await register({mode:'DRAFT'});
assert.equal(draft.officialNumber, null);
assert.equal((await api('letters/'+draft.id,invalid,undefined,'PUT')).status,400);
const publish = 'letters/' + draft.id + '/register';
assert.equal((await api(publish, {numberingRuleId:0})).status, 400);
const attempts = await Promise.all(Array.from({length:6}, () => api(publish, {})));
assert.deepEqual(attempts.map(r=>r.status).sort(), [200,400,400,400,400,400]);
assert.equal(attempts.find(r=>r.status===200)!.data.sequenceNumber,22);
const path = 'letters/' + first.id;
const form = new FormData();
form.append('file', new Blob(['%PDF-1.4\nstartxref\n0\n%%EOF'], {type:'application/pdf'}), 'QA_FORCE_ROLLBACK.pdf');
const failedUpload = await fetch('http://127.0.0.1:' + QA_PORT + '/api/' + path + '/attachments', {
  method:'POST', headers:{Authorization:'Bearer ' + token}, body:form, redirect:'error',
});
assert.equal(failedUpload.status,400);
assert.equal((await failedUpload.json()).error,'Gagal mengunggah berkas lampiran.');
const edited = await api(path, {...payload, subject:'Edited subject',letterDate:year+'-01-01'}, undefined, 'PUT');
assert.equal(edited.status,200);
assert.equal(edited.data.officialNumber,first.officialNumber);
assert.equal(edited.data.letterDate,first.letterDate);
assert.equal((await api(path+'/cancel',{reason:' '.repeat(12)})).status,400);
const reason = {reason:'Duplicate entry for QA'};
const cancelled = await api(path+'/cancel', reason);
assert.equal(cancelled.data.officialNumber,first.officialNumber);
assert.equal((await api(path+'/cancel',reason)).status,400);
assert.equal((await api(path,payload,undefined,'PUT')).status,400);
assert.equal((await register({},same)).status,'CANCELLED');
const rollbackKey = randomUUID();
assert.equal((await api('letters',{...payload,subject:'QA_FORCE_ROLLBACK'},rollbackKey)).status,400);
assert.equal((await api('letters?search=QA_FORCE_ROLLBACK')).data.total,0);
assert.equal((await register({letterDate:year+'-01-01'},rollbackKey)).sequenceNumber,23);
assert.equal((await register({letterDate:(year+1)+'-01-01'})).sequenceNumber,1);
const incoming = {category:'INCOMING',externalOriginalNumber:'EXT-01'};
for (const [month, expected] of [['01',1],['02',1],['01',2]] as const)
  assert.equal((await register({...incoming,letterDate:year+'-'+month+'-01'})).sequenceNumber,expected);
assert.equal((await api('letters',{...payload,letterDate:year+'-02-30'})).status,400);
assert.equal((await api('letters',{...payload,departmentId:master.departments.find((d:any)=>!d.isActive).id})).status,400);
await api('auth/logout',{});
console.log('Integrity: concurrent registration, retries, immutable numbers, cancellation, rollback and period resets passed');
