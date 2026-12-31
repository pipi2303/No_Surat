import test from 'node:test';
import assert from 'node:assert/strict';
import { tenantMetrics, type CompanyOverview } from '../src/lib/platform.ts';

test('dashboard counts companies, not invitations, and matches each company filter', () => {
  const row: CompanyOverview = {
    slug:'main', name:'Main', code:'MAIN', active:true, version:1, plan:'Enterprise',
    limits:{users:null, departments:null, registrations:null, storage:null},
    usage:{users:1, departments:1, registrations:0, storage:1048576},
    admins:1, pending:0, expired:0,
  };
  const rows: CompanyOverview[] = [
    row,
    {...row, slug:'trial', term:{kind:'trial', until:'2027-01-08'}, limits:{...row.limits,storage:1}},
    {...row, slug:'expired', term:{kind:'subscription', until:'2026-12-31'}},
    {...row, slug:'paused', active:false, term:{kind:'trial', until:'2027-01-04'}},
    {...row, slug:'new', admins:0, pending:3, expired:2},
  ];
  const metrics = tenantMetrics(rows,'2027-01-01');
  assert.deepEqual(Object.fromEntries(metrics.map(m=>[m.id,m.count])),{
    all:5,active:2,inactive:1,needsAdmin:1,pending:1,expired:1,trial:1,ending:1,ended:1,limit:1
  });
  for(const id of ['limit','ending','trial'])
    assert.deepEqual(rows.filter(metrics.find(m=>m.id===id)!.matches).map(r=>r.slug),['trial']);
  assert(tenantMetrics([]).every(m=>m.count===0));
});
