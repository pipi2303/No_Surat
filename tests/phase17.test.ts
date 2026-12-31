import test from 'node:test';
import assert from 'node:assert/strict';
import { officeDate } from '../src/lib/letterDates.ts';
import { termStatus, type Term } from '../src/lib/subscriptionTerm.ts';
import { onboardingStatus } from '../src/lib/platform.ts';
import { termInput } from '../src/middleware/termInput.ts';

test('trial expires at midnight Jakarta, with seven-day warning', () => {
  const term: Term = {kind:'trial',until:'2026-12-31'};
  assert.equal(termStatus(term,'2026-12-23'),'current');
  assert.equal(termStatus(term,'2026-12-24'),'ending');
  assert.equal(termStatus(term,officeDate(new Date('2026-12-31T16:59:59Z'))),'ending');
  assert.equal(termStatus(term,officeDate(new Date('2026-12-31T17:00:00Z'))),'expired');
  assert.equal(termStatus(undefined),'unlimited');
  assert.equal(termStatus(null),'unlimited');
});

test('suspension has priority over expiration and invalid terms cannot be saved',()=>{
  const term: Term={kind:'subscription',until:'2001-01-01'};
  const row={admins:1,pending:0,term};
  assert.equal(onboardingStatus({...row,active:false}),'Ditangguhkan');
  assert.equal(onboardingStatus({...row,active:true}),'Paket berakhir');
  assert(!termInput.safeParse(term).success);
  assert(!termInput.safeParse({...term,until:'2099-02-29'}).success);
  assert(termInput.safeParse({...term,until:officeDate()}).success);
});
