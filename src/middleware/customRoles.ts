import { Router } from 'express';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import { currentTenant } from '../db/tenancy.ts';
import { lockPolicy, PlanError } from '../db/limits.ts';
import { recordAuditLog } from '../db/repository.ts';
import { customRoles, users } from '../db/schema.ts';
import { actionKeys, availableActions, bases, superAdmins, type Action } from '../lib/roleAccess.ts';
import { requireAuth, requireRoles, type AuthRequest } from './auth.ts';

const input = z
  .object({
    name: z
      .string()
      .trim()
      .min(3)
      .max(60)
      .regex(/^[\p{L}\p{N}][\p{L}\p{N} ._&()-]*$/u),
    base: z.enum(bases),
    grants: z.array(z.enum(actionKeys as [Action, ...Action[]])).max(actionKeys.length),
  })
  .strict();
const revision = z.number().int().positive();
type Writer = Pick<typeof db, 'select' | 'execute'>;

export async function validateAssignment(tx: Writer, id: string | null, base: string) {
  if (!id) return;
  const [role] = await tx.select().from(customRoles).where(eq(customRoles.id, id)).for('share');
  if (!role || role.base !== base)
    throw new PlanError('Peran khusus tidak sesuai dengan perusahaan atau peran dasar.', 400);
}

export const customRoleRoutes = Router();
customRoleRoutes.use(requireAuth, requireRoles(superAdmins));
customRoleRoutes.post('/', save);
customRoleRoutes.put('/:id', save);
customRoleRoutes.delete('/:id', save);

async function save(req: AuthRequest, res: import('express').Response) {
  try {
    const actor = req.authUser!;
    const id = req.method === 'POST' ? undefined : z.string().uuid().parse(req.params.id);
    const expected = id ? revision.parse(req.body?.revision) : undefined;
    const data =
      req.method === 'DELETE'
        ? null
        : id
          ? input.extend({ revision }).parse(req.body)
          : input.parse(req.body);
    if (data) {
      const allowed = availableActions(data.base);
      if (
        data.grants.some((key) => !allowed.includes(key)) ||
        new Set(data.grants).size !== data.grants.length
      )
        throw new PlanError('Izin melebihi peran dasar atau berulang.', 400);
      if (
        [
          'superadmin',
          'admin',
          'admingahrd',
          'staff',
          'auditor',
          'platformowner',
          'operatorplatform',
        ].includes(data.name.toLowerCase().replace(/[^a-z]/g, ''))
      )
        throw new PlanError('Gunakan nama yang berbeda dari peran bawaan.', 400);
    }
    const result = await db.transaction(async (tx) => {
      await lockPolicy(tx, currentTenant().id);
      const [before] = id
        ? await tx.select().from(customRoles).where(eq(customRoles.id, id)).for('update')
        : [];
      if (id && !before) throw new PlanError('Peran tidak ditemukan.', 404);
      if (before && (before.revision !== expected || (data && before.base !== data.base)))
        throw new PlanError('Peran berubah atau peran dasar berbeda. Muat ulang daftar.', 409);
      let after: typeof customRoles.$inferSelect | undefined;
      if (!id && data) {
        [after] = await tx.insert(customRoles).values(data).returning();
      } else if (id && before && data) {
        [after] = await tx
          .update(customRoles)
          .set({ ...data, revision: before.revision + 1 })
          .where(eq(customRoles.id, id))
          .returning();
        await tx.execute(
          sql`UPDATE users SET revoked_before=clock_timestamp(), updated_at=now() WHERE custom_role_id=${id}`,
        );
        await tx.execute(
          sql`DELETE FROM login_sessions WHERE uid IN (SELECT uid FROM users WHERE custom_role_id=${id})`,
        );
        await tx.execute(
          sql`DELETE FROM password_resets WHERE uid IN (SELECT uid FROM users WHERE custom_role_id=${id})`,
        );
      } else if (id) {
        if ((await tx.select({ id: users.id }).from(users).where(eq(users.customRoleId, id)).limit(1)).length)
          throw new PlanError('Pindahkan semua pengguna dari peran ini sebelum menghapusnya.', 409);
        await tx.delete(customRoles).where(eq(customRoles.id, id));
      }
      await recordAuditLog(
        {
          userUid: actor.uid,
          userName: actor.name,
          userRole: actor.roleCode,
          entityType: 'CUSTOM_ROLE',
          entityId: id ?? after!.id,
          action: !id ? 'CREATE_ROLE' : data ? 'UPDATE_ROLE' : 'DELETE_ROLE',
          description: 'Peran khusus ' + (after ?? before)!.name,
          beforeValue: before,
          afterValue: after,
        },
        tx,
      );
      return after ?? { ok: true };
    });
    res.status(id ? 200 : 201).json(result);
  } catch (error: any) {
    if (error instanceof z.ZodError)
      return res.status(400).json({ error: 'Periksa nama, dasar, dan izin peran.' });
    if (error instanceof PlanError) return res.status(error.status).json({ error: error.message });
    if ((error.cause?.code ?? error.code) === '23505')
      return res.status(409).json({ error: 'Nama peran sudah digunakan.' });
    res.status(500).json({ error: 'Peran tidak dapat disimpan.' });
  }
}
