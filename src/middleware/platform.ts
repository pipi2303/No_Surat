import { createHash, randomBytes } from 'node:crypto';
import { Router, type Response, type Request } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, maintenance, pool } from '../db/index.ts';
import { currentTenant } from '../db/tenancy.ts';
import { checkWrite, ensureAdminRemains, lockPolicy, PlanError } from '../db/limits.ts';
import {
  companyInput,
  createAdmin,
  onboard,
  platformAudit,
  scopePlatformTx,
  type PlatformTx,
  type Actor,
} from '../db/onboarding.ts';
import { hashPassword, recordAuditLog } from '../db/repository.ts';
import { evaluate, readPolicy } from '../lib/plans.ts';
import { requireAuth, type AuthRequest } from './auth.ts';
import { isOperator } from './subscriptions.ts';

const inviteInput = z.object({ name: z.string().trim().min(3).max(100), email: companyInput.shape.email });
const createInput = companyInput
  .extend({
    adminName: inviteInput.shape.name,
    plan: z.enum(['Starter', 'Professional', 'Enterprise']),
  })
  .strict();
const change = z.object({ active: z.boolean(), reason: z.string().trim().min(5).max(300) });
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
function failure(res: Response, error: any) {
  if (error instanceof PlanError) return res.status(error.status).json({ error: error.message });
  if (error instanceof z.ZodError)
    return res.status(400).json({ error: 'Periksa isian ' + error.issues[0].path.join('.') + '.' });
  if ((error.cause?.code ?? error.code) === '23505')
    return res.status(409).json({ error: 'Kode perusahaan atau email sudah terdaftar.' });
  console.error('Platform operation failed', error.cause?.code ?? error.name);
  return res.status(500).json({ error: 'Operasi gagal. Muat ulang dan periksa status perusahaan.' });
}

export const platform = Router();
platform.use(requireAuth, (req: AuthRequest, res, next) => {
  if (!isOperator(req)) return res.status(403).json({ error: 'Khusus operator platform.' });
  next();
});

// A single aggregate per business table. Never return customer records or credentials.
platform.get('/', async (_req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT t.slug,t.active,t.status_version,c.company_name,c.company_code,
        f.policy,f.reports,f.audit_trail,u.members,u.admins,d.departments,r.registrations,s.bytes,i.pending,i.expired
      FROM tenants t JOIN company_settings c ON c.tenant_id=t.id
      LEFT JOIN tenant_features f ON f.tenant_id=t.id
      LEFT JOIN (SELECT tenant_id,count(*) members,
        count(*) FILTER (WHERE role_code='SUPER_ADMIN' AND NOT is_demo) admins
        FROM users WHERE is_active GROUP BY tenant_id) u ON u.tenant_id=t.id
      LEFT JOIN (SELECT tenant_id,count(*) departments FROM departments WHERE is_active GROUP BY tenant_id) d ON d.tenant_id=t.id
      LEFT JOIN (SELECT tenant_id,count(*) registrations FROM audit_logs WHERE action='REGISTER_LETTER'
        AND created_at >= (date_trunc('month',now() AT TIME ZONE 'Asia/Jakarta') AT TIME ZONE 'Asia/Jakarta')::timestamp
        GROUP BY tenant_id) r ON r.tenant_id=t.id
      LEFT JOIN (SELECT tenant_id,sum(file_size) bytes FROM letter_attachments GROUP BY tenant_id) s ON s.tenant_id=t.id
      LEFT JOIN (SELECT tenant_id,count(*) FILTER (WHERE expires_at>now()) pending,
        count(*) FILTER (WHERE expires_at<=now()) expired FROM admin_invitations GROUP BY tenant_id) i ON i.tenant_id=t.id
      ORDER BY t.id DESC`);
    res.json(
      rows.map((r) => {
        const policy = readPolicy(r);
        return {
          slug: r.slug,
          name: r.company_name,
          code: r.company_code,
          version: r.status_version,
          active: r.active,
          plan: policy.plan,
          limits: evaluate(policy).limits,
          admins: Number(r.admins),
          pending: Number(r.pending),
          expired: Number(r.expired),
          usage: {
            users: Number(r.members),
            departments: Number(r.departments),
            storage: Number(r.bytes),
            registrations: Number(r.registrations),
          },
        };
      }),
    );
  } catch (e) {
    failure(res, e);
  }
});

async function manage<T>(slug: string, run: (tx: PlatformTx, id: number) => Promise<T>) {
  if (slug === 'main') throw new PlanError('Gunakan Manajemen Pengguna untuk perusahaan utama.');
  return maintenance.transaction(async (tx) => {
    const row = (await tx.execute(sql`SELECT id FROM tenants WHERE slug=${slug} AND active FOR SHARE`))
      .rows[0];
    if (!row) throw new PlanError('Perusahaan tidak aktif atau tidak ditemukan.', 404);
    const id = Number(row.id);
    await scopePlatformTx(tx, id);
    await lockPolicy(tx, id);
    return run(tx, id);
  });
}

platform.get('/:slug/history', async (req, res) => {
  try {
    const before = z.coerce.number().int().positive().max(2147483647).optional().parse(req.query.before);
    const events = await maintenance.transaction(async (tx) => {
      // Only allow platform events, including for a suspended company.
      const [tenant] = (await tx.execute(sql`SELECT id FROM tenants WHERE slug=${req.params.slug}`)).rows;
      if (!tenant) throw new PlanError('Perusahaan tidak ditemukan.', 404);
      await scopePlatformTx(tx, Number(tenant.id));
      return (
        await tx.execute(sql`SELECT id,action,user_name AS actor,description,
        created_at::timestamptz AS at FROM audit_logs
        WHERE ${before ? sql`id < ${before} AND` : sql``} (
          (entity_type='TENANT' AND user_role IN ('PLATFORM_OWNER','SYSTEM') AND action IN
            ('CREATE_TENANT','SUSPEND_TENANT','RESUME_TENANT','DISABLE_ADMIN','ENABLE_ADMIN',
             'REVOKE_INVITE','INVITE_ADMIN','REISSUE_INVITE','UPDATE_SUBSCRIPTION'))
          OR (entity_type='USER' AND action='ACTIVATE_ADMIN' AND user_role='SUPER_ADMIN'))
        ORDER BY id DESC LIMIT 21`)
      ).rows;
    });
    res.json({ items: events.slice(0, 20), more: events.length > 20 });
  } catch (e) {
    failure(res, e);
  }
});

async function invite(
  tx: PlatformTx,
  id: number,
  slug: string,
  actor: Actor,
  name: string,
  email: string,
  previous?: string,
) {
  await checkWrite(tx, undefined, 'users', 1, id);
  if ((await tx.execute(sql`SELECT 1 FROM users WHERE lower(email)=${email}`)).rows.length) {
    throw new PlanError('Email sudah terdaftar di perusahaan ini.', 409);
  }
  const token = randomBytes(32).toString('hex');
  const hash = digest(token);
  const result = previous
    ? await tx.execute(sql`UPDATE admin_invitations SET invitation_id=gen_random_uuid(), token_hash=${hash},
        expires_at=now()+interval '24 hours' WHERE email=${email} AND invitation_id=${previous} AND name=${name}
        RETURNING invitation_id,expires_at`)
    : await tx.execute(sql`INSERT INTO admin_invitations(name,email,token_hash,expires_at)
        VALUES (${name},${email},${hash},now()+interval '24 hours')
        ON CONFLICT (tenant_id,email) DO NOTHING RETURNING invitation_id,expires_at`);
  if (!result.rows.length)
    throw new PlanError(
      previous
        ? 'Undangan telah berubah. Buka kembali Kelola admin.'
        : 'Undangan sudah ada. Gunakan Terbitkan ulang untuk menggantinya.',
      409,
    );
  await platformAudit(
    tx,
    actor,
    id,
    previous ? 'REISSUE_INVITE' : 'INVITE_ADMIN',
    (previous ? 'Mengganti undangan Super Admin untuk ' : 'Menerbitkan undangan Super Admin untuk ') + email,
  );
  return { id: result.rows[0].invitation_id, slug, email, token, expires: result.rows[0].expires_at };
}

platform.post('/', async (req: AuthRequest, res) => {
  try {
    const data = createInput.parse(req.body);
    const actor = req.authUser!;
    const company = companyInput.parse(data);
    res
      .status(201)
      .json(
        await onboard(company, data.plan, actor, (tx, id) =>
          invite(tx, id, data.slug, actor, data.adminName, data.email),
        ),
      );
  } catch (e) {
    failure(res, e);
  }
});

platform.put('/:slug/status', async (req: AuthRequest, res) => {
  try {
    const slug = String(req.params.slug);
    if (slug === 'main') throw new PlanError('Perusahaan utama harus tetap aktif.');
    const { active, reason, version } = change
      .extend({ version: z.number().int().nonnegative() })
      .strict()
      .parse(req.body);
    await maintenance.transaction(async (tx) => {
      const [row] = (
        await tx.execute(sql`UPDATE tenants SET active=${active},status_version=status_version+1
        WHERE slug=${slug} AND active<>${active} AND status_version=${version} RETURNING id`)
      ).rows;
      if (!row) throw new PlanError('Status sudah berubah. Muat ulang daftar.', 409);
      const id = Number(row.id);
      await scopePlatformTx(tx, id);
      if (!active) {
        await tx.execute(sql`DELETE FROM login_sessions`);
        await tx.execute(sql`DELETE FROM admin_invitations`);
      }
      await tx.execute(sql`UPDATE users SET revoked_before=clock_timestamp()`);
      await platformAudit(
        tx,
        req.authUser!,
        id,
        active ? 'RESUME_TENANT' : 'SUSPEND_TENANT',
        (active ? 'Mengaktifkan kembali ' : 'Menangguhkan ') + slug + ' · ' + reason,
      );
    });
    res.json({ ok: true });
  } catch (e) {
    failure(res, e);
  }
});

platform.get('/:slug/admins', async (req, res) => {
  try {
    res.json(
      await manage(req.params.slug, async (tx) => ({
        admins: (
          await tx.execute(sql`SELECT id,name,email,is_active AS active FROM users
        WHERE role_code='SUPER_ADMIN' AND NOT is_demo ORDER BY name`)
        ).rows,
        invitations: (
          await tx.execute(
            sql`SELECT invitation_id AS id,name,email,expires_at AS expires FROM admin_invitations ORDER BY expires_at DESC`,
          )
        ).rows,
      })),
    );
  } catch (e) {
    failure(res, e);
  }
});

platform.post('/:slug/invitations', async (req: AuthRequest, res) => {
  try {
    const slug = String(req.params.slug);
    const { name, email, previous } = inviteInput
      .extend({ previous: z.string().uuid().optional() })
      .strict()
      .parse(req.body);
    res
      .status(201)
      .json(await manage(slug, (tx, id) => invite(tx, id, slug, req.authUser!, name, email, previous)));
  } catch (e) {
    failure(res, e);
  }
});

platform.delete('/:slug/invitations', async (req: AuthRequest, res) => {
  try {
    const { email, invitationId } = z
      .object({ email: companyInput.shape.email, invitationId: z.string().uuid() })
      .strict()
      .parse(req.body);
    await manage(String(req.params.slug), async (tx, id) => {
      const result = await tx.execute(
        sql`DELETE FROM admin_invitations WHERE email=${email} AND invitation_id=${invitationId} RETURNING email`,
      );
      if (!result.rows.length) throw new PlanError('Undangan sudah tidak berlaku.', 409);
      await platformAudit(tx, req.authUser!, id, 'REVOKE_INVITE', 'Mencabut undangan untuk ' + email);
    });
    res.json({ ok: true });
  } catch (e) {
    failure(res, e);
  }
});

platform.put('/:slug/admins/:id', async (req: AuthRequest, res) => {
  try {
    const adminId = z.coerce.number().int().positive().parse(req.params.id);
    const { active, reason } = change.strict().parse(req.body);
    await manage(String(req.params.slug), async (tx, id) => {
      if (active) await checkWrite(tx, undefined, 'users', 1, id);
      else await ensureAdminRemains(tx, adminId);
      const [admin] = (
        await tx.execute(sql`UPDATE users SET is_active=${active},revoked_before=clock_timestamp(),updated_at=now()
        WHERE id=${adminId} AND role_code='SUPER_ADMIN' AND NOT is_demo AND is_active<>${active}
        RETURNING uid,email`)
      ).rows;
      if (!admin) throw new PlanError('Admin tidak ditemukan atau status telah berubah.', 409);
      await tx.execute(sql`DELETE FROM login_sessions WHERE uid=${admin.uid}`);
      await platformAudit(
        tx,
        req.authUser!,
        id,
        active ? 'ENABLE_ADMIN' : 'DISABLE_ADMIN',
        (active ? 'Mengaktifkan ' : 'Menonaktifkan ') + admin.email + ' · ' + reason,
      );
    });
    res.json({ ok: true });
  } catch (e) {
    failure(res, e);
  }
});

export async function activateAdmin(req: Request, res: Response) {
  try {
    const { token, password, email } = z
      .object({
        token: z.string().regex(/^[a-f0-9]{64}$/),
        password: z.string().min(12).max(128),
        email: companyInput.shape.email,
      })
      .strict()
      .parse(req.body);
    await db.transaction(async (tx) => {
      await lockPolicy(tx, currentTenant().id);
      const [invitation] = (
        await tx.execute(sql`DELETE FROM admin_invitations
        WHERE email=${email} AND token_hash=${digest(token)} AND expires_at>now() RETURNING name`)
      ).rows;
      if (!invitation) throw new PlanError('Undangan tidak valid, sudah dipakai, atau kedaluwarsa.', 400);
      await checkWrite(tx, undefined, 'users');
      const admin = await createAdmin(tx, email, String(invitation.name), hashPassword(password));
      await recordAuditLog(
        {
          userUid: admin.uid,
          userName: String(invitation.name),
          userRole: 'SUPER_ADMIN',
          action: 'ACTIVATE_ADMIN',
          entityType: 'USER',
          entityId: admin.uid,
          description: 'Aktivasi akun Super Admin ' + email,
        },
        tx,
      );
    });
    res.json({ ok: true });
  } catch (e) {
    failure(res, e);
  }
}
