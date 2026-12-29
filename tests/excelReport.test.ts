import test from 'node:test';
import assert from 'node:assert/strict';
import writeExcelFile from 'write-excel-file/node';
import CFB from 'cfb';
import { reportSheet } from '../src/lib/excelReport.ts';

test('Excel reports preserve numeric counts, text and literal values', async () => {
  const data = reportSheet([{ No: 1, Perihal: '=1+2' }, { Perihal: 'Rapat & Arsip', No: 2 }]);
  const buffer = await writeExcelFile(data, { sheet: 'Laporan Surat' }).toBuffer();
  const zip = CFB.read(buffer, { type: 'buffer' });
  function xml(name: string) {
    const entry = CFB.find(zip, '/xl/' + name);
    assert.ok(entry);
    return Buffer.from(entry.content).toString('utf8');
  }
  assert.match(xml('workbook.xml'), /Laporan Surat/);
  const sheet = xml('worksheets/sheet1.xml');
  assert.doesNotMatch(sheet, /<f[ >]/);
  assert.match(sheet, /r="A3"[^>]*><v>2<\/v>/);
  const text = sheet + (CFB.find(zip, '/xl/sharedStrings.xml') ? xml('sharedStrings.xml') : '');
  assert.match(text, /=1\+2/);
  assert.match(text, /Rapat &amp; Arsip/);
});
