import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, features, readPolicy, defaultPolicy } from '../src/lib/plans.ts';

test('existing companies retain features and unlimited quotas, respecting legacy restrictions', () => {
  const { enabled, limits } = evaluate(readPolicy());
  assert(features.every(k => enabled[k]));
  assert(Object.values(limits).every(v => v === null));
  const old = evaluate(readPolicy({ reports: false, audit_trail: false }));
  assert(!old.enabled.reports && !old.enabled.excel && !old.enabled.csv && !old.enabled.auditTrail);
});

test('plan, add-on, operator exclusions and tenant preferences compose without changing defaults', () => {
  const policy = defaultPolicy();
  policy.plan = 'Starter';
  policy.addons = ['INCOMING', 'excel'];
  policy.blocked = ['OUTGOING'];
  policy.disabled = ['INCOMING', 'reports'];
  policy.limits = { users: 0, registrations: null };
  const { grants, enabled, limits } = evaluate(policy);
  assert(grants.INCOMING && !enabled.INCOMING);
  assert(!enabled.INTERNAL && !enabled.OUTGOING);
  assert(grants.excel && !enabled.excel && !enabled.csv);
  assert.equal(limits.users, 0);
  assert.equal(limits.registrations, null);
  assert.equal(evaluate(defaultPolicy()).limits.users, null);
});
