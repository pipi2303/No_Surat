import test from 'node:test';
import assert from 'node:assert/strict';
import { onboardingStatus } from '../src/lib/platform.ts';

test('onboarding status distinguishes administrative readiness from company access', () => {
  assert.equal(onboardingStatus({active:true,admins:0,pending:1}), 'Menunggu aktivasi');
  assert.equal(onboardingStatus({active:true,admins:0,pending:0}), 'Perlu admin');
  assert.equal(onboardingStatus({active:true,admins:1,pending:2}), 'Aktif');
  assert.equal(onboardingStatus({active:false,admins:1,pending:0}), 'Ditangguhkan');
});
