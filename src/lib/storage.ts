import { currentTenant } from '../db/tenancy.ts';
import { randomUUID } from 'node:crypto';
import path from 'path';
import fs from 'fs';
import { Storage, Bucket } from '@google-cloud/storage';

const GCS_BUCKET = process.env.GCS_BUCKET;
let bucket: Bucket | null = null;

export async function initStorage(): Promise<void> {
  if (!GCS_BUCKET) return;
  try {
    bucket = new Storage().bucket(GCS_BUCKET);
  } catch (e) {
    throw new Error('Gagal menghubungkan penyimpanan GCS.', { cause: e });
  }
}

export const IS_GCS = !!GCS_BUCKET;

export function generateStoredName(originalName: string): string {
  const safe = originalName.replace(/[^a-zA-Z0-9._-]/g, '_');
  return `tenant-${currentTenant().id}-${randomUUID()}-${safe.slice(-150)}`;
}

function checkName(name: string) {
  const { id } = currentTenant();
  const legacy = id === 1 && !name.startsWith('tenant-');
  if (path.basename(name) !== name || name === '.' || name === '..' ||
      (!legacy && !name.startsWith(`tenant-${id}-`))) throw new Error('Nama lampiran tidak valid.');
}

export async function saveFile(buffer: Buffer, storedName: string, mimeType: string): Promise<void> {
  checkName(storedName);
  if (!bucket) throw new Error('Penyimpanan GCS belum tersedia.');
  await bucket.file(storedName).save(buffer, { metadata: { contentType: mimeType } });
}

export function getReadStream(storedName: string, uploadsDir: string): NodeJS.ReadableStream {
  checkName(storedName);
  if (bucket) return bucket.file(storedName).createReadStream();
  return fs.createReadStream(path.join(uploadsDir, path.basename(storedName)));
}

export async function removeFile(storedName: string, uploadsDir: string): Promise<void> {
  checkName(storedName);
  if (bucket) {
    await bucket.file(storedName).delete({ ignoreNotFound: true } as never);
    return;
  }
  const fp = path.join(uploadsDir, path.basename(storedName));
  await fs.promises.unlink(fp).catch(err => {
    if (err.code !== 'ENOENT') throw err;
  });
}
