import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import type { PoolClient } from 'pg';
import { performanceMonitor, queryGroup } from '../src/lib/performance.ts';

test('slow SQL uses a finite set of labels for the registered workload', () => {
  for (const [statement, expected] of [
    ['select id from "letters" where subject ilike $1', 'letterSearch'],
    ['select count(*) from letters group by status', 'letterSummary'],
    ['select count(*) from letters', 'letterCount'],
    ['select id from letters order by id', 'letterRead'],
    ['select id from tenants where active for share', 'tenantLock'],
    ['select id from tenants where slug=$1', 'tenantLookup'],
    ['UPDATE login_sessions SET last_seen=now()', 'session'],
    ['insert into "numbering_counters" values ($1)', 'numbering'],
    ['select * from letter_attachments', 'attachment'],
    ['insert into audit_logs values ($1)', 'audit'],
    ['select * from very_private_table', 'other'],
  ]) assert.equal(queryGroup(statement), expected);
});

test('slow query details omit secrets and reset after a report', async () => {
  const monitor = performanceMonitor();
  const client = {query: async (_query: object) => sleep(510)};
  monitor.observe(client as unknown as PoolClient);
  await client.query({text:'SELECT * FROM letters WHERE subject ILIKE $1 /*PRIVATE*/',values:['SECRET']});
  const result = monitor.flush();
  assert.equal(result.queries.SELECT.slow,1);
  assert.equal(result.slowGroups['SELECT.letterSearch'].count,1);
  assert(!/SECRET|PRIVATE|ILIKE/.test(JSON.stringify(result)));
  assert.deepEqual(monitor.flush().slowGroups,{});
});
