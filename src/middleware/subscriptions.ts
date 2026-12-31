import { termInput } from './termInput.ts';
import { termStatus, termLabel } from '../lib/subscriptionTerm.ts';
import { Router } from 'express';
import { z } from 'zod';
import { sql } from 'drizzle-orm';
import { requireAuth, requireRoles, requestToken, type AuthRequest } from './auth.ts';
import { currentTenant } from '../db/tenancy.ts';
import { lockPolicy, PlanError, used } from '../db/limits.ts';
import { maintenance, pool } from '../db/index.ts';
import { recordAuditLog } from '../db/repository.ts';
import { evaluate, features, quotas, readPolicy, type Feature, type Policy } from '../lib/plans.ts';

export function isOperator(req: AuthRequest) {
  return currentTenant().slug === 'main' && !!process.env.PLATFORM_OWNER_UID &&
    req.authUser?.uid === process.env.PLATFORM_OWNER_UID && req.authUser.roleCode === 'SUPER_ADMIN' &&
    !req.authUser.isDemo && req.provider==='password' && !!requestToken(req)?.startsWith('session_');
}

const list = z.array(z.enum(features as [Feature, ...Feature[]])).max(features.length)
  .refine(items => new Set(items).size === items.length);
const revision = z.number().int().nonnegative();
const limit = z.number().int().nonnegative().max(10000000).nullable().optional();
const operatorChange = z.object({
  term: termInput, revision, plan: z.enum(['Starter', 'Professional', 'Enterprise']), addons: list, blocked: list,
  limits: z.object({ users: limit, departments: limit, registrations: limit, storage: limit }).strict(),
}).strict();
const localChange = z.object({ revision, disabled: list }).strict();

export const subscriptions = Router();
subscriptions.use(requireAuth, requireRoles(['SUPER_ADMIN']));
subscriptions.get('/', async (req: AuthRequest, res, next) => {
  try {
    const tenant = currentTenant();
    const operator = isOperator(req);
    const slugs = operator
      ? (await pool.query('SELECT slug FROM tenants WHERE active ORDER BY slug')).rows.map(r => r.slug)
      : [tenant.slug];
    res.json({ operator, slugs, own: tenant.slug });
  } catch (error) { next(error); }
});

subscriptions.route('/:slug').get(settings).put(settings);
async function settings(req: AuthRequest, res: import('express').Response, next: import('express').NextFunction) {
  const operator = isOperator(req);
  const actor = req.authUser!;
  const slug = String(req.params.slug);
  if (!operator && slug !== currentTenant().slug) return res.sendStatus(403);
  try {
    const result = await maintenance.transaction(async tx => {
      const tenant = (await tx.execute(sql`SELECT id FROM tenants WHERE active AND slug=${slug} FOR SHARE`)).rows[0];
      if (!tenant) throw new PlanError('Perusahaan tidak tersedia.', 404);
      const id = Number(tenant.id);
      await lockPolicy(tx, id);
      const row = (await tx.execute(sql`SELECT * FROM tenant_features WHERE tenant_id=${id}`)).rows[0];
      const before = readPolicy(row);
      let policy: Policy = before;
      let version = Number(row?.revision ?? 0);
      if (req.method === 'PUT') {
        const change = (operator ? operatorChange : localChange).safeParse(req.body);
        if (!change.success) throw new PlanError('Pengaturan fitur atau kuota tidak valid.', 400);
        const data = change.data;
        if (data.revision !== version) throw new PlanError('Pengaturan telah berubah. Muat ulang sebelum menyimpan.', 409);
        if ('plan' in data) {
          if (data.addons.some(k => data.blocked.includes(k))) throw new PlanError('Pilihan fitur bertentangan.', 400);
          if (slug === 'main' && data.term) throw new PlanError('Perusahaan utama tidak dapat dibatasi waktunya.', 400);
          if (termStatus(before.term) === 'expired' && data.term === undefined)
            throw new PlanError('Tentukan masa berlaku baru untuk memperpanjang akses.', 400);
          policy = { ...before, term: data.term === undefined ? before.term : data.term, plan: data.plan, limits: data.limits, addons: data.addons, blocked: data.blocked };
        } else {
          const grants = evaluate(before).grants;
          if (data.disabled.some(k => !grants[k])) throw new PlanError('Fitur tidak termasuk dalam paket.');
          policy = { ...before, disabled: [...before.disabled.filter(k => !grants[k]), ...data.disabled] };
        }
        if (evaluate(before).enabled.google && !evaluate(policy).enabled.google) {
          await tx.execute(sql`SET LOCAL ROLE nosurat_runtime`);
          await tx.execute(sql`SELECT set_config('nosurat.tenant_id',${String(id)},true)`);
          const admins = await tx.execute(sql`SELECT 1 FROM users WHERE tenant_id=${id} AND is_active
            AND NOT is_demo AND role_code='SUPER_ADMIN' AND password_hash<>'' LIMIT 1`);
          await tx.execute(sql`DELETE FROM login_sessions WHERE tenant_id=${id} AND provider='google'`);
          await tx.execute(sql`RESET ROLE`);
          if (!admins.rows.length) throw new PlanError('Siapkan Super Admin dengan kata sandi sebelum menonaktifkan Google.', 409);
        }
        version++;
        await tx.execute(sql`INSERT INTO tenant_features(tenant_id,policy,revision)
          VALUES (${id},${JSON.stringify(policy)}::jsonb,${version})
          ON CONFLICT(tenant_id) DO UPDATE SET policy=excluded.policy,revision=excluded.revision,reports=true,audit_trail=true`);
      }
      // No business data is read as the owner. Return aggregate consumption only.
      await tx.execute(sql`SET LOCAL ROLE nosurat_runtime`);
      await tx.execute(sql`SELECT set_config('nosurat.tenant_id',${String(id)},true)`);
      if (policy !== before && termStatus(before.term) === 'expired') {
        // A renewal must not reactivate sessions or credentials issued before expiry.
        await tx.execute(sql`DELETE FROM login_sessions`);
        await tx.execute(sql`DELETE FROM password_resets`);
        await tx.execute(sql`DELETE FROM admin_invitations`);
        await tx.execute(sql`UPDATE users SET revoked_before=clock_timestamp()`);
      }
      if (policy !== before) await recordAuditLog({
        userUid: actor.uid, userName: actor.name, userRole: operator ? 'PLATFORM_OWNER' : actor.roleCode,
        action: 'UPDATE_SUBSCRIPTION', entityType: 'TENANT', entityId: String(id),
        description: 'Pengaturan paket ' + slug + ' · ' + termLabel(before.term) + ' → ' + termLabel(policy.term),
        beforeValue: before, afterValue: policy,
      }, tx);
      const usage: Partial<Record<typeof quotas[number], number>> = {};
      for (const key of quotas) usage[key] = await used(tx, key);
      return { slug, revision: version, policy, usage };
    });
    res.json(result);
  } catch (error) {
    if (error instanceof PlanError) return res.status(error.status).json({ error: error.message });
    next(error);
  }
}
