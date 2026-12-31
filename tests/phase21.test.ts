import test from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { databaseFailure, QueueBusy, TenantWriteQueue } from '../src/db/writeQueue.ts';

test('queue preserves caller context and FIFO while other tenants proceed', async () => {
  const queue = new TenantWriteQueue(2);
  const context = new AsyncLocalStorage<number>();
  const events: number[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const submit = (tenant: number, n: number) => context.run(n, () => queue.run(tenant, async () => {
    events.push(context.getStore()!);
    if (n === 1) await gate;
  }));
  const tasks = [submit(1,1), submit(1,2), submit(1,3)];
  await assert.rejects(submit(1,4), QueueBusy);
  await submit(2,5);
  assert.deepEqual(events, [1,5]);
  release();
  await Promise.all(tasks);
  assert.deepEqual(events, [1,5,2,3]);
});

test('expired jobs never execute and failure releases the next writer', async () => {
  const queue = new TenantWriteQueue(1, 15);
  let fail!: (error: Error) => void;
  const active = queue.run(3, () => new Promise((_, reject) => { fail = reject; }));
  let ran = false;
  await assert.rejects(queue.run(3, async () => { ran = true; }), QueueBusy);
  const next = queue.run(3, async () => 42);
  fail(new Error('rollback'));
  await assert.rejects(active, /rollback/);
  assert.equal(await next, 42);
  assert.equal(ran, false);
});

test('classify wrapped transient database errors without returning raw messages', () => {
  const wrapped = (code: string) => new Error('query', {cause: Object.assign(new Error('private'), {code})});
  assert.equal(databaseFailure(wrapped('55P03')), '55P03');
  assert.equal(databaseFailure(wrapped('23505')), undefined);
  assert.equal(databaseFailure(new QueueBusy()), 'queue_busy');
  assert.equal(databaseFailure(new Error('timeout exceeded when trying to connect')), 'connection_unavailable');
});
