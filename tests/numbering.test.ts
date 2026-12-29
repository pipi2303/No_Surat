import assert from 'node:assert/strict';
import test from 'node:test';
import { validatePublication, validateRule } from '../src/db/repository.ts';

const rule = {
  formatTemplate: '{SEQ}/{DEPT}/{TYPE}/{ROMAN_MONTH}/{YEAR}',
  separator: '/', scopeType: 'DEPT_AND_TYPE', resetPeriod: 'MONTHLY', isActive: true,
};

test('period and scope must be distinguishable in official numbers', () => {
  assert.doesNotThrow(() => validateRule(rule));
  for (const token of ['{SEQ}', '{DEPT}', '{TYPE}', '{ROMAN_MONTH}', '{YEAR}']) {
    assert.throws(() => validateRule({ ...rule, formatTemplate: rule.formatTemplate.replace(token, '') }));
  }
  assert.doesNotThrow(() => validateRule({
    ...rule, formatTemplate: '{SEQ}', scopeType: 'GLOBAL', resetPeriod: 'NEVER',
  }));
});

test('active formats must differ after applying the separator', () => {
  const other = { ...rule, name: 'Keluar', formatTemplate: rule.formatTemplate.replaceAll('/', '-') };
  assert.throws(() => validateRule({ ...rule, separator: '-' }, [other]), /Keluar/);
  assert.doesNotThrow(() => validateRule({ ...rule, separator: '-' }, [{ ...other, isActive: false }]));
  assert.doesNotThrow(() => validateRule({ ...rule, formatTemplate: 'INT/' + rule.formatTemplate }, [other]));
});

test('incoming letters require an original number and valid dates at publication', () => {
  const letter = {
    category: 'INCOMING', subject: 'Surat', summary: 'Dokumen', sender: 'GA', recipient: 'HR',
    destination: 'Jakarta', registrationDate: '2028-03-02', letterDate: '2028-02-29',
  };
  assert.throws(() => validatePublication(letter), /nomor asli/);
  assert.throws(() => validatePublication({ ...letter, externalOriginalNumber: '  ' }), /nomor asli/);
  assert.doesNotThrow(() => validatePublication({ ...letter, externalOriginalNumber: 'AB-01' }));
  assert.throws(() => validatePublication({ ...letter, category: 'OUTGOING', letterDate: '2027-02-29' }), /Tanggal/);
});
