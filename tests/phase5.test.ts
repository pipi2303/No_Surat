import assert from 'node:assert/strict';
import test from 'node:test';
import { groupLetters, toCSV } from '../src/lib/reportRows.ts';
import type { LetterRecord } from '../src/types.ts';

const letters = [
  { category: 'OUTGOING', status: 'DRAFT', letterDate: '2025-10-10' },
  { category: 'INCOMING', status: 'REGISTERED', letterDate: '2026-10-11' },
  { category: 'INCOMING', status: 'CANCELLED', letterDate: '2026-10-12' },
] as LetterRecord[];

test('summary counts include each letter once and keep years separate', () => {
  for (const tab of ['MONTHLY_RECAP','BY_CATEGORY','BY_DEPARTMENT','BY_TYPE'] as const) {
    const rows = groupLetters(tab, letters);
    assert.equal(rows.reduce((sum, r) => sum + Number(r.Total), 0), 3);
    for (const row of rows) {
      assert.equal(Number(row.Terdaftar) + Number(row.Draft) + Number(row.Dibatalkan), row.Total);
    }
  }
  assert.deepEqual(groupLetters('MONTHLY_RECAP', letters).map(r => [r.Bulan, r.Total]), [['2025-10',1],['2026-10',2]]);
  assert.equal(groupLetters('BY_CATEGORY', letters).find(r => r.Kategori === 'Surat Masuk')?.Dibatalkan, 1);
});

test('CSV quotes multiline fields and neutralizes spreadsheet formulas', () => {
  assert.equal(toCSV([{ Judul: ' =1+1', Nama: 'A, "B"\nC' }]), '\uFEFF"Judul","Nama"\r\n"\' =1+1","A, ""B""\nC"');
  assert.equal(toCSV([]), '');
});
