import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { officeDate } from '../src/lib/letterDates.ts';

const { QA_PORT, QA_EMAIL, QA_MAIN_PASSWORD, QA_DR } = process.env;
assert(QA_PORT && /^\d+$/.test(QA_PORT) && QA_EMAIL && QA_MAIN_PASSWORD);
assert(QA_DR === 'seed' || QA_DR === 'restored');
const seed = QA_DR === 'seed';
const state = seed ? {} : JSON.parse(readFileSync('qa-state.json','utf8'));

for (const slug of ['main','beta']) {
  let token = state[slug]?.token;
  async function api(path:string, body?:object, expected=200, key?:string) {
    const headers = new Headers({'X-Surat-Tenant':slug});
    if (token) headers.set('Authorization','Bearer '+token);
    if (key) headers.set('Idempotency-Key',key);
    if (body && !(body instanceof FormData)) headers.set('Content-Type','application/json');
    const res = await fetch('http://127.0.0.1:'+QA_PORT+'/api/'+path,{
      method:body?'POST':'GET', headers, redirect:'error',signal:AbortSignal.timeout(20000),
      body:body instanceof FormData ? body : JSON.stringify(body),
    });
    assert.equal(res.status,expected,slug+' '+path+' HTTP '+res.status);
    return res.headers.get('content-type')?.includes('json') ? res.json() : res.text();
  }
  if (!seed) {
    await api('auth/me',undefined,401);
    token = undefined;
  }
  token = (await api('auth/login',{email:QA_EMAIL,password:QA_MAIN_PASSWORD})).token;
  assert(token);
  assert.equal((await api('auth/me')).user.tenant.slug,slug);
  const pdf = '%PDF-1.4\n%'+slug+'\nstartxref\n0\n%%EOF';
  if (seed) {
    const master = await api('master-bundle');
    const key = randomUUID();
    const payload = {
      category:'OUTGOING',mode:'REGISTER',letterDate:officeDate(),registrationDate:officeDate(),
      departmentId:master.departments.find((d:{code:string})=>d.code==='HRD').id,
      classificationId:master.classifications[0].id,
      letterTypeId:master.letterTypes.find((t:{code:string})=>t.code==='SK').id,
      subject:'Recovery '+slug,summary:'Recovery QA',sender:'QA',recipient:'HR',destination:'HR',
    };
    const letter = await api('letters',payload,201,key);
    assert.equal(letter.sequenceNumber,1);
    const form = new FormData();
    form.append('file',new Blob([pdf],{type:'application/pdf'}),'qa.pdf');
    const attachment = await api('letters/'+letter.id+'/attachments',form,201);
    state[slug] = {token,key,payload,id:letter.id,number:letter.officialNumber,file:attachment.id};
  } else {
    const saved = state[slug];
    const other = state[slug==='main'?'beta':'main'];
    const letters = await api('letters');
    assert.equal(letters.total,1);
    assert.equal(letters.items[0].subject,saved.payload.subject);
    assert.equal(letters.items[0].officialNumber,saved.number);
    assert.equal(await api('attachments/'+saved.file+'/download'),pdf);
    await api('letters/'+other.id,undefined,404);
    await api('attachments/'+other.file+'/download',undefined,404);
    const replay = await api('letters',saved.payload,201,saved.key);
    assert.equal(replay.id,saved.id);
    assert.equal(replay.officialNumber,saved.number);
    const next = await api('letters',{...saved.payload,subject:'After restore '+slug},201,randomUUID());
    assert.equal(next.sequenceNumber,2);
    assert.notEqual(next.officialNumber,saved.number);
    assert.equal((await api('letters')).total,2);
  }
}
if (seed) writeFileSync('qa-state.json',JSON.stringify(state),{mode:0o600,flag:'wx'});
else console.log('Both tenants: stale sessions rejected, access isolated, downloads, replay and next numbers OK');
