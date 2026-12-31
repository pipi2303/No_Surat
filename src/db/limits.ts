import { termStatus } from '../lib/subscriptionTerm.ts';
import { sql } from 'drizzle-orm';
import type { db } from './index.ts';
import { currentTenant } from './tenancy.ts';
import { readPolicy, evaluate, quotaLabels, type Feature, type Quota } from '../lib/plans.ts';

type Writer = Pick<typeof db, 'execute'>;
export class PlanError extends Error {
  constructor(message: string, public status = 403) { super(message); }
}

// Registration events are immutable, including when a letter is later cancelled.
// The timestamp column follows the database session timezone. Boundaries use WIB.
const usageSQL = {
  users: sql`SELECT count(*) AS used FROM users WHERE is_active`,
  departments: sql`SELECT count(*) AS used FROM departments WHERE is_active`,
  storage: sql`SELECT coalesce(sum(file_size),0) AS used FROM letter_attachments`,
  registrations: sql`SELECT count(*) AS used FROM audit_logs WHERE action='REGISTER_LETTER'
    AND created_at >= (date_trunc('month',now() AT TIME ZONE 'Asia/Jakarta') AT TIME ZONE 'Asia/Jakarta')::timestamp`,
};
export async function used(tx: Writer, key: Quota) {
  return Number((await tx.execute(usageSQL[key])).rows[0].used);
}

export async function lockPolicy(tx: Writer, id: number) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(71001, ${id}::int)`);
}

// Check entitlement and consumption after acquiring the same lock used by policy edits.
// The lock is released only after the write and its audit event commit or roll back.
export async function checkWrite(tx: Writer, category?: string, key?: Quota, amount = 1, tenantId = currentTenant().id) {
  await lockPolicy(tx, tenantId);
  const row = (await tx.execute(sql`SELECT policy,reports,audit_trail FROM tenant_features`)).rows[0];
  const policy = readPolicy(row);
  if (termStatus(policy.term) === 'expired')
    throw new PlanError('Masa berlaku perusahaan berakhir. Perpanjang paket terlebih dahulu.');
  const { enabled, limits } = evaluate(policy);
  if ((category && !enabled[category as Feature]) || (key === 'storage' && !enabled.attachments)) {
    throw new PlanError('Fitur tidak aktif. Arsip lama tetap dapat dibaca.');
  }
  if (!key || !amount) return;
  const limit = limits[key];
  if (limit != null && (await used(tx, key)) + amount > limit * (key === 'storage' ? 1048576 : 1)) {
    throw new PlanError('Kuota tercapai untuk ' + quotaLabels[key].toLowerCase() + '. Hubungi admin perusahaan.', 409);
  }
}

export async function ensureAdminRemains(tx: Writer, id: number) {
  const other = await tx.execute(sql`SELECT 1 FROM users WHERE id<>${id} AND role_code='SUPER_ADMIN'
    AND is_active AND NOT is_demo AND password_hash<>'' LIMIT 1`);
  if (!other.rows.length) throw new PlanError('Pertahankan satu Super Admin aktif dengan kata sandi.', 409);
}
