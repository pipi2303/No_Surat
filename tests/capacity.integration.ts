import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { pool, db } from '../src/db/index.ts';
import { resolveTenant, withTenant } from '../src/db/tenancy.ts';
import { issueSession } from '../src/lib/sessions.ts';

assert.equal(process.env.QA_SCALE,'disposable');
assert.equal(process.env.SQL_HOST,'127.0.0.1');
const base = 'http://127.0.0.1:' + process.env.PORT;
const actors: {id:number;slug:string;token:string;body:string}[] = [];
const tenants = (await pool.query('SELECT id,slug FROM tenants ORDER BY id')).rows;
assert.equal(tenants.length,100);
for (const {slug,id} of tenants) {
  const tenant = await resolveTenant(pool,slug);
  await withTenant(tenant!, () => db.transaction(async tx => {
    const users = await tx.execute('SELECT uid FROM users ORDER BY id');
    assert.equal(users.rows.length,2);
    const refs = await tx.execute(`SELECT (SELECT id FROM departments WHERE code='HRD') AS "departmentId",
      (SELECT id FROM letter_types WHERE code='BA') AS "letterTypeId",
      (SELECT min(id) FROM letter_classifications) AS "classificationId"`);
    for (const user of users.rows) {
      const token = await issueSession(String(user.uid),tx,'QA');
      const body = JSON.stringify({...refs.rows[0],category:'OUTGOING',mode:'REGISTER',
        subject:'Capacity test',summary:'Capacity test',sender:'QA',recipient:'HR',destination:'HR',
        letterDate:'2027-01-01',registrationDate:'2027-01-01'});
      actors.push({id,slug,token,body});
    }
  }));
}
const stability = process.env.QA_STABILITY === 'disposable';
if (!stability) await pool.end();
const numbers = new Set<string>();
const stats = async () => (await fetch(base+'/qa-stats')).json();
let failures = 0;
async function wave(n:number, offset = 0, burst = false) {
  const times:number[] = [];
  const errors: Record<string, number> = {};
  const before = await stats();
  const start = performance.now();
  const clients = burst ? Array.from({length:n}, (_,i) => actors[i%4]) : actors.slice(offset,offset+n);
  const results = await Promise.allSettled(clients.map(async (actor,i) => {
    const write = burst || i%10 === 9;
    const path = write ? 'letters' : i%10 < 3 ? 'dashboard?year=2026' :
      i%10 < 7 ? 'letters?year=2026' : 'letters?search=Agenda%2099';
    const t = performance.now();
    const response = await fetch(base+'/api/'+path,{
      headers:{Authorization:'Bearer '+actor.token,'X-Surat-Tenant':actor.slug,
        'Content-Type':'application/json','Idempotency-Key':randomUUID()},
      method:write?'POST':'GET',body:write?actor.body:undefined,redirect:'error',signal:AbortSignal.timeout(60000)
    });
    const data = await response.json();
    if (response.status !== (write?201:200)) throw Error(path+' HTTP '+response.status);
    if (write) {
      assert.equal(data.tenantId,actor.id);
      assert.equal(data.status,'REGISTERED');
      assert(data.officialNumber);
      const key = actor.id+':'+data.officialNumber;
      assert(!numbers.has(key));
      numbers.add(key);
    } else {
      const rows = data.recentLetters ?? data.items ?? data.letters;
      assert(rows.length && rows.every((r:{tenantId:number}) => r.tenantId===actor.id));
      assert.equal(data.kpis?.totalLetters ?? data.total,path.includes('search')?11:1000);
    }
    times.push(performance.now()-t);
  }));
  const elapsed = performance.now()-start;
  const after = await stats();
  for (const result of results) if (result.status==='rejected') {
    const code = result.reason?.cause?.code;
    const reason = String(result.reason).slice(0,140) + (typeof code === 'string' ? ' '+code : '');
    errors[reason]=(errors[reason]??0)+1;
    failures++;
  }
  times.sort((a,b)=>a-b);
  const percentile = (p:number) => Math.round(times[Math.ceil(p*times.length)-1]);
  if (!stability || n > 10 || Object.keys(errors).length) console.log(JSON.stringify({scenario:burst?"parallel-register":"mixed",users:new Set(clients).size,
    readWait95:after.readWait95,writeWait95:after.writeWait95,peakConnections:after.peakConnections,received:after.received,success:times.length,errors,p50:percentile(.5),p95:percentile(.95),
    p99:percentile(.99),elapsedMs:Math.round(elapsed),successPerSec:Math.round(1000*times.length/elapsed),
    cpuPct:Math.round((after.cpu-before.cpu)/(10*elapsed)),rssMiB:after.rss,queued:after.queued}));
  return times;
}
if (stability) {
  const { runStability } = await import('./stability.ts');
  try {
    const expected = await runStability(base, actors[0], wave);
    assert.equal(failures,0);
    assert.equal(numbers.size,expected);
  } finally { await pool.end(); }
} else {
  await wave(50);
  await wave(100);
  await wave(40,0,true);
  assert.equal(numbers.size,55);
  for (const actor of [actors[0],actors[2]]) {
    assert.equal([...numbers].filter(key => key.startsWith(actor.id+':')).length,20);
  }
  console.log('Waiting for the per-IP rate window');
  await sleep(61000);
  await wave(200);
  assert.equal(failures,0);
  assert.equal(numbers.size,75);
}
