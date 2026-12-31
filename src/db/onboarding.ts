import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { maintenance } from './index.ts';
import { tenantFeatures, users } from './schema.ts';
import { ensureSeeded, recordAuditLog } from './repository.ts';
import { termLabel } from '../lib/subscriptionTerm.ts';
import { defaultPolicy, type Policy } from '../lib/plans.ts';

export const companyInput = z.object({
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{0,47}$/)
    .refine((s) => s !== 'main'),
  name: z.string().trim().min(3).max(150),
  code: z.string().trim().min(2).max(12).toUpperCase(),
  email: z.string().trim().max(254).email().toLowerCase(),
});
export type PlatformTx = Parameters<Parameters<typeof maintenance.transaction>[0]>[0];
export type Actor = { uid: string; name: string };

export async function scopePlatformTx(tx: PlatformTx, id: number) {
  await tx.execute(sql`SET LOCAL ROLE nosurat_runtime`);
  await tx.execute(sql`SELECT set_config('nosurat.tenant_id', ${String(id)}, true)`);
}

export function platformAudit(tx: PlatformTx, actor: Actor, id: number, action: string, description: string) {
  return recordAuditLog(
    {
      userUid: actor.uid,
      userName: actor.name,
      userRole: actor.uid === 'system' ? 'SYSTEM' : 'PLATFORM_OWNER',
      action,
      entityType: 'TENANT',
      entityId: String(id),
      description,
    },
    tx,
  );
}

export async function onboard<T>(
  company: z.infer<typeof companyInput>,
  plan: Policy['plan'],
  actor: Actor,
  setup: (tx: PlatformTx, id: number) => Promise<T>,
  term?: Policy['term'],
) {
  return maintenance.transaction(async (tx) => {
    const [tenant] = (await tx.execute<{id:number}>(sql`INSERT INTO tenants(slug) VALUES (${company.slug}) RETURNING id`)).rows;
    await tx.insert(tenantFeatures).values({ tenantId: tenant.id, policy: { ...defaultPolicy(), plan, term } });
    await scopePlatformTx(tx, tenant.id);
    await ensureSeeded(company, tx);
    const result = await setup(tx, tenant.id);
    await platformAudit(tx, actor, tenant.id, 'CREATE_TENANT', 'Inisialisasi ' + company.name + ' · ' + plan + ' · ' + termLabel(term));
    return result;
  });
}

export async function createAdmin(
  tx: Pick<PlatformTx, 'insert'>,
  email: string,
  name: string,
  passwordHash: string,
) {
  const [admin] = await tx
    .insert(users)
    .values({
      uid: 'user-' + randomUUID(),
      name,
      email,
      passwordHash,
      roleCode: 'SUPER_ADMIN',
    })
    .returning({ uid: users.uid, id: users.id });
  return admin;
}
