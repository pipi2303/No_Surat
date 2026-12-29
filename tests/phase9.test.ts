import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultPolicy, evaluate } from '../src/lib/plans.ts';
import { admins, editors, knownRole, restrictedContent, reviewers, roleFeatures, roles, superAdmins } from '../src/lib/roleAccess.ts';

test('role access denies unknown roles and separates writers, readers and administrators', () => {
  assert.equal(knownRole('UNKNOWN'), false);
  assert.deepEqual(roles.filter(role => superAdmins.includes(role)), ['SUPER_ADMIN']);
  assert.deepEqual(roles.filter(role => admins.includes(role)), ['SUPER_ADMIN', 'ADMIN_GA_HRD']);
  assert.deepEqual(roles.filter(restrictedContent), ['STAFF', 'AUDITOR']);
  assert(!editors.includes('AUDITOR'));
  assert(!reviewers.includes('STAFF'));
});

test('role feature flags only narrow subscription rights without mutating the tenant', () => {
  const { enabled } = evaluate(defaultPolicy());
  Object.freeze(enabled);
  for (const role of roles) {
    const ui = roleFeatures(role, enabled);
    assert(ui.reports);
    for (const kind of ['csv', 'excel', 'print', 'json'] as const) {
      assert.equal(ui[kind], admins.includes(role));
      assert.equal(roleFeatures(role, { ...enabled, [kind]: false })[kind], false);
    }
  }
});
