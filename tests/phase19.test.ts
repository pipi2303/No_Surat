import test from 'node:test';
import assert from 'node:assert/strict';
import { auditJson, safeAudit } from '../src/lib/auditPrivacy.ts';

test('audit payloads retain role and quota changes without credential or contact fields', () => {
  const user = {roleCode:'STAFF',isActive:false,customRoleId:null, passwordHash:'secret',email:'qa@example.org',token:'secret'};
  assert.deepEqual(JSON.parse(auditJson('USER',user)!),{roleCode:'STAFF',isActive:false,customRoleId:null});
  assert.equal(auditJson('AUTH',user),null);
  assert.equal(auditJson('UNKNOWN',user),null);
  assert.equal(auditJson('META',{ip:'127.0.0.1',ticket:'secret',code:'123456'}),null);
  assert.deepEqual(JSON.parse(auditJson('TENANT',{limits:{users:0,storage:null,password:'secret'},term:{kind:'trial',token:'secret'}})!),
    {limits:{users:0,storage:null},term:{kind:'trial'}});
});

test('legacy snapshots are filtered on read and malformed payloads are withheld',()=>{
  const row = safeAudit({entityType:'LETTER',description:'Menerbitkan nomor ABC (Private\nsubject)',
    reason:'Hubungi qa@example.org',beforeValueJson:'not-json',metadataJson:'{"ip":"10.0.0.1","factor":"off"}',
    afterValueJson:JSON.stringify({status:'REGISTERED',summary:'Private',subject:'Private',adminNotes:'Private'})});
  assert.equal(row.beforeValueJson,null);
  assert.equal(row.afterValueJson,'{"status":"REGISTERED"}');
  assert.equal(row.metadataJson,'{"factor":"off"}');
  assert.doesNotMatch(JSON.stringify(row),/Private|example.org|10\.0/);
  assert.equal(auditJson('ATTACHMENT',{fileName:'Private',storedName:'Private',letterId:1}),'{"letterId":1}');
});
