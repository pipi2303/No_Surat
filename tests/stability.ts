import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { existsSync, writeFileSync, unlinkSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { db, pool } from '../src/db/index.ts';
import { resolveTenant, withTenant } from '../src/db/tenancy.ts';

type Actor = {id:number; slug:string; token:string; body:string};

async function waitFor(check:()=>boolean) {
  for (let i=0;i<250;i++) {
    if (check()) return;
    await sleep(20);
  }
  throw Error('Database bridge did not switch state');
}

async function verifyRecovery(base:string, actor:Actor) {
  const tenant = await resolveTenant(pool,actor.slug);
  assert(tenant && tenant.id === actor.id);
  const health = async () => {
    const res = await fetch(base+'/api/health',{signal:AbortSignal.timeout(20000)});
    await res.text();
    return res.status;
  };
  const post = (key:string) => fetch(base+'/api/letters',{
    method:'POST', redirect:'error', signal:AbortSignal.timeout(20000),body:actor.body,
    headers:{Authorization:'Bearer '+actor.token,'X-Surat-Tenant':actor.slug,
      'Idempotency-Key':key,'Content-Type':'application/json'},
  });
  const check = async (n:number) => withTenant(tenant,async () => {
    const result = await db.execute(`SELECT
      (SELECT count(*)::int FROM letters WHERE subject='Capacity test') AS letters,
      (SELECT count(*)::int FROM letter_requests) AS requests,
      (SELECT count(*)::int FROM audit_logs WHERE action='REGISTER_LETTER') AS audits`);
    assert.deepEqual(result.rows[0],{letters:n,requests:n,audits:n});
  });
  await check(0);
  const key = randomUUID();
  writeFileSync('qa-disconnect','');
  try {
    await waitFor(()=>existsSync('qa-disconnected'));
    assert.equal(await health(),503);
    const unavailable = await post(key);
    assert.equal(unavailable.status,503);
    await unavailable.text();
    await check(0);
  } finally {
    unlinkSync('qa-disconnect');
    await waitFor(()=>!existsSync('qa-disconnected'));
  }
  const start = performance.now();
  assert.equal(await health(),200);
  const retried = await post(key);
  assert.equal(retried.status,201);
  assert.equal((await retried.json()).sequenceNumber,1);
  await check(1);
  console.log('Database recovery through successful retry and verification, ms',Math.round(performance.now()-start));

  // Discard the upstream response after commit and close the client socket.
  const lostKey = randomUUID();
  let committed: {id:number;officialNumber:string;sequenceNumber:number} | undefined;
  const proxy = createServer(async (_req,res)=>{
    try {
      const upstream = await post(lostKey);
      if (upstream.status===201) committed = await upstream.json();
    } catch {
      res.writeHead(502).end();
      return;
    }
    res.destroy();
  });
  proxy.listen(0,'127.0.0.1');
  await once(proxy,'listening');
  try {
    const address = proxy.address();
    assert(address && typeof address !== 'string');
    await assert.rejects(fetch('http://127.0.0.1:'+address.port,{method:'POST',signal:AbortSignal.timeout(25000)}),TypeError);
  } finally { proxy.close(); }
  assert(committed && committed.officialNumber);
  assert.equal(committed.sequenceNumber,2);
  await check(2);
  const replay = await post(lostKey);
  assert.equal(replay.status,201);
  const saved = await replay.json();
  assert.equal(saved.id,committed.id);
  assert.equal(saved.officialNumber,committed.officialNumber);
  await check(2);
  console.log('Lost response recovered with identical ID and number, no duplicate audit');
}

export async function runStability(base:string, actor:Actor, wave:(n:number,offset?:number)=>Promise<number[]>) {
  assert.equal(process.env.QA_STABILITY,'disposable');
  assert.equal(new URL(base).hostname,'127.0.0.1');
  await verifyRecovery(base,actor);
  const sample = async () => {
    const stats = await (await fetch(base+'/qa-stats?sample=1')).json();
    assert.equal(stats.waiting,0);
    assert.equal(stats.active,0);
    return Math.round(stats.heap/1048576*10)/10;
  };
  await wave(200);
  const heap = [await sample()];
  let offset = 0;
  const minutes = Number(process.env.QA_MINUTES);
  assert(Number.isInteger(minutes) && minutes >= 3 && minutes <= 60);
  for (let minute=0;minute<minutes;minute++) {
    const waves = minute===0 ? 8 : 15;
    const start = performance.now();
    const times:number[] = [];
    for (let i=0;i<waves;i++) {
      times.push(...await wave(10,offset));
      offset = (offset+10)%200;
      await sleep(Math.max(0,start+(i+1)*60000/waves-performance.now()));
    }
    times.sort((a,b)=>a-b);
    heap.push(await sample());
    console.log(JSON.stringify({minute:heap.length-1,success:times.length,expected:waves*10,
      p95Ms:Math.round(times[Math.ceil(times.length*.95)-1]),heapMiB:heap.at(-1)}));
  }
  console.log('Post-GC heap MiB',heap);
  assert(heap[minutes]-heap[1] < 16,'Retained heap grew by at least 16 MiB after warmup');
  return 28 + (minutes-1)*15;
}
