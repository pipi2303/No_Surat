import { PublicError } from '../lib/publicError.ts';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import CFB from 'cfb';

const mime: Record<string, string> = {
  pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

// Inspect the ZIP directory and only decompress the two Word XML parts, with
// explicit limits. No archive paths are written to the filesystem.
function isDocx(data: Buffer) {
  const end = data.lastIndexOf(Buffer.from('504b0506', 'hex'));
  if (end < 0 || data.readUInt32LE(0) !== 0x04034b50) return false;
  const count = data.readUInt16LE(end + 10);
  let offset = data.readUInt32LE(end + 16);
  if (count > 4096 || offset + data.readUInt32LE(end + 12) !== end) return false;
  const parts = new Map<string, string>();
  for (let i = 0; i < count; i++) {
    if (data.readUInt32LE(offset) !== 0x02014b50) return false;
    const length = data.readUInt16LE(offset + 28);
    const name = data.toString('utf8', offset + 46, offset + 46 + length);
    if (/vbaProject\.bin$/i.test(name)) return false;
    if (name === '[Content_Types].xml' || name === 'word/document.xml') {
      const method = data.readUInt16LE(offset + 10);
      const size = data.readUInt32LE(offset + 20);
      const local = data.readUInt32LE(offset + 42);
      if (parts.has(name) || data.readUInt32LE(local) !== 0x04034b50 || ![0, 8].includes(method)) return false;
      const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
      if (start + size > offset) return false;
      const raw = data.subarray(start, start + size);
      const content = method === 8 ? inflateRawSync(raw, { maxOutputLength: 16 * 1024 * 1024 }) : raw;
      if (content.length !== data.readUInt32LE(offset + 24)) return false;
      parts.set(name, content.toString('utf8'));
    }
    offset += 46 + length + data.readUInt16LE(offset + 30) + data.readUInt16LE(offset + 32);
  }
  return offset === end && !!parts.get('[Content_Types].xml')?.includes('wordprocessingml.document.main+xml') &&
    /<(?:\w+:)?document[\s>]/.test(parts.get('word/document.xml') || '');
}

function matches(ext: string, data: Buffer) {
  switch (ext) {
    case 'png':
      return data.subarray(0, 16).toString('hex') === '89504e470d0a1a0a0000000d49484452' &&
        data.includes(Buffer.from('IDAT')) && data.subarray(-12).toString('hex') === '0000000049454e44ae426082';
    case 'jpg':
    case 'jpeg':
      return data.subarray(0, 3).toString('hex') === 'ffd8ff' && data.includes(Buffer.from([255, 218])) &&
        data.readUInt16BE(data.length - 2) === 0xffd9;
    case 'pdf':
      return /^%PDF-\d\.\d/.test(data.toString('latin1', 0, 8)) && data.includes(Buffer.from('startxref')) &&
        data.subarray(-1024).toString('latin1').trimEnd().endsWith('%%EOF');
    case 'docx': return isDocx(data);
    case 'doc': {
      if (data.subarray(0, 8).toString('hex') !== 'd0cf11e0a1b11ae1') return false;
      const doc = CFB.read(data, { type: 'buffer' });
      const stream = CFB.find(doc, '/WordDocument');
      return stream?.content?.[0] === 0xec && stream.content[1] === 0xa5;
    }
    default: return false;
  }
}

export function validateAttachment(file: { originalname: string; mimetype: string; buffer: Buffer }) {
  const ext = path.extname(file.originalname).slice(1).toLowerCase();
  const expected = mime[ext];
  try {
    if (expected && (file.mimetype === expected || file.mimetype === 'application/octet-stream') &&
        matches(ext, file.buffer)) return expected;
  } catch {
    // Reject malformed container offsets and invalid compressed data.
  }
  throw new PublicError('Isi, format, atau ekstensi berkas tidak sesuai. Gunakan PDF, DOC, DOCX, JPG, atau PNG yang valid.');
}
