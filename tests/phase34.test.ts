import assert from 'node:assert/strict';
import test from 'node:test';
import {guardedRequest} from '../src/lib/requestGuard.ts';

const stalled = ({signal}:RequestInit) => new Promise<never>((_,reject) => {
  signal!.addEventListener('abort',()=>reject(signal!.reason),{once:true});
});

test('simultaneous submissions send once and release their key on completion', async () => {
  let sent = 0;
  let finish!: () => void;
  const submit = () => guardedRequest('write',{},1000, async () => {
    sent++;
    return new Promise<void>(resolve=>{ finish = resolve; });
  });
  const first = submit();
  await assert.rejects(submit(), /sedang diproses/);
  assert.equal(sent,1);
  assert.equal(await guardedRequest('other',{},1000,async()=>42),42);
  finish();
  await first;
  assert.equal(await guardedRequest('write',{},1000,async()=>7),7);
});

test('read timeout and write uncertainty are distinct and release pending operations', async () => {
  await assert.rejects(guardedRequest(null,{},10,stalled),/Periksa koneksi/);
  await assert.rejects(guardedRequest('publish',{},10,stalled),/Periksa hasil tindakan/);
  await assert.rejects(guardedRequest('publish',{},1000,async()=>{throw Error('503');}),/503/);
  assert.equal(await guardedRequest('publish',{},1000,async()=>true),true);
});

test('caller cancellation propagates without turning into a timeout or blocking future reads', async () => {
  const c = new AbortController();
  const request = guardedRequest(null,{signal:c.signal},1000,stalled);
  assert.equal(await guardedRequest(null,{},1000,async()=>true),true);
  c.abort();
  await assert.rejects(request,{name:'AbortError'});
  await assert.rejects(guardedRequest(null,{signal:c.signal},1000,stalled),{name:'AbortError'});
});
