import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultPolicy, evaluate } from '../src/lib/plans.ts';
import { actionKeys, effectiveActions } from '../src/lib/roleAccess.ts';

const enterprise = evaluate(defaultPolicy()).enabled;
test('custom grants cannot exceed the base role', () => {
  const staff = effectiveActions('STAFF', enterprise, actionKeys);
  assert(staff.includes('letter:create'));
  assert(!staff.includes('attachment:delete'));
  assert(!staff.includes('audit:view'));
  assert.deepEqual(effectiveActions('AUDITOR', enterprise, ['letter:edit','report:view']), ['report:view']);
  assert.deepEqual(effectiveActions('ADMIN_GA_HRD', enterprise, []), []);
});

test('subscription restrictions override custom grants while preserving archive reads', () => {
  const starter = evaluate({ ...defaultPolicy(), plan:'Starter', blocked:['reports','print'] }).enabled;
  assert.deepEqual(effectiveActions('ADMIN_GA_HRD',starter,[
    'attachment:download','attachment:upload','report:view','audit:view','report:export'
  ]),['attachment:download']);
});

test('draft creation does not grant publication', () => {
  assert.deepEqual(effectiveActions('STAFF',enterprise,['letter:create']),['letter:create']);
});
