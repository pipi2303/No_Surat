import { evaluate, defaultPolicy } from '../src/lib/plans.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { currentTenant, withTenant } from '../src/db/tenancy.ts';
import { generateStoredName, getReadStream } from '../src/lib/storage.ts';

const company = (id: number) => ({ id, slug: 'test-' + id, features: evaluate(defaultPolicy()).enabled });

test('tenant context follows async work without a default company outside the request', async () => {
  assert.throws(currentTenant);
  await Promise.all([1,2,1,2].map(id => withTenant(company(id), async () => {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(currentTenant().id, id);
    assert.match(generateStoredName('memo.pdf'), new RegExp('^tenant-' + id + '-'));
  })));
  assert.throws(currentTenant);
});

test('storage rejects another tenant prefix, invalid paths and unscoped legacy files outside main', () => {
  withTenant(company(2), () => {
    for (const name of ['old.pdf', 'tenant-20-doc.pdf', 'tenant-1-other.pdf', 'tenant-2-../a.pdf']) {
      assert.throws(() => getReadStream(name, '.'), /Nama lampiran/);
    }
  });
  withTenant(company(1), () => assert.throws(() => getReadStream('tenant-2-doc.pdf', '.'), /Nama lampiran/));
});
