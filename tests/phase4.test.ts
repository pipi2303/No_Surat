import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import XLSX from 'xlsx';
import { officeDate, officeYear, applicableRules } from '../src/lib/letterDates.ts';
import { validateAttachment } from '../src/lib/attachmentValidation.ts';

test('WIB calendar changes year at 17:00 UTC', () => {
  assert.equal(officeDate(new Date('2026-12-31T16:59:59Z')), '2026-12-31');
  assert.equal(officeDate(new Date('2026-12-31T17:00:00Z')), '2027-01-01');
  assert.equal(officeYear(new Date('2027-01-01T00:01:00+07:00')), 2027);
});

test('rule selection respects effective dates, category, active state and backdating', () => {
  const first = { id: 1, category: 'OUTGOING', isActive: true, effectiveDate: '2026-01-01' };
  const second = { ...first, id: 2, effectiveDate: '2027-01-01' };
  const all = { ...first, id: 3, category: 'ALL' };
  const rules = [second, all, first, { ...second, id: 4, isActive: false }];
  assert.deepEqual(applicableRules(rules, 'OUTGOING', '2025-12-31'), []);
  assert.deepEqual(applicableRules(rules, 'OUTGOING', '2026-12-31'), [first]);
  assert.deepEqual(applicableRules(rules, 'OUTGOING', '2027-01-01'), [second]);
  assert.deepEqual(applicableRules(rules, 'INTERNAL', '2027-01-01'), [all]);
});

test('attachment signatures, MIME and extension must agree', () => {
  const png = readFileSync(new URL('../public/icon-192.png', import.meta.url));
  const file = { originalname: 'surat.png', mimetype: 'image/png', buffer: png };
  assert.equal(validateAttachment(file), 'image/png');
  assert.throws(() => validateAttachment({ ...file, mimetype: 'text/html' }));
  assert.throws(() => validateAttachment({ ...file, originalname: 'surat.pdf', mimetype: 'application/pdf' }));
  assert.throws(() => validateAttachment({ ...file, buffer: png.subarray(0, 12) }));
  for (const ext of ['doc', 'docx', 'jpg', 'pdf']) {
    assert.throws(() => validateAttachment({ originalname: 'a.' + ext, mimetype: 'application/octet-stream', buffer: Buffer.from('invalid') }));
  }
});

test('DOCX must contain Word document and content types, not an arbitrary ZIP', () => {
  const { utils, write } = XLSX.CFB;
  const doc = utils.cfb_new();
  const validate = () => validateAttachment({
    originalname: 'letter.docx', mimetype: 'application/octet-stream',
    buffer: write(doc, { type: 'buffer', fileType: 'zip', compression: true }),
  });
  utils.cfb_add(doc, 'word/document.xml', Buffer.from('<w:document></w:document>'));
  assert.throws(validate);
  utils.cfb_add(doc, '[Content_Types].xml', Buffer.from('<Types ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'));
  assert.match(validate(), /wordprocessingml/);
});
