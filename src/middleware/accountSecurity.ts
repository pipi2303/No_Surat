import { emailFactor, usesEmailOtp } from '../lib/emailOtp.ts';
import { newPassword as passwordPolicy } from '../lib/passwordPolicy.ts';
import { Router } from 'express';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import { users } from '../db/schema.ts';
import { hashPassword, recordAuditLog, verifyPassword } from '../db/repository.ts';
import { checkFactor, enroll, mandatory, recoveryCodes, setup } from '../lib/mfa.ts';
import { digest } from '../lib/sessions.ts';
import { requestToken, requireAuth, type AuthRequest } from './auth.ts';

export const accountSecurity = Router();
accountSecurity.use(requireAuth);
accountSecurity.get('/', async (req: AuthRequest, res, next) => {
  try {
    const user = req.authUser!;
    const hash = digest(requestToken(req)!);
    const { rows: sessions } =
      await db.execute(sql`SELECT session_id as id,device,provider,created_at as "created",last_seen as "seen",
    expires_at as "expires",token_hash=${hash} as "current" FROM login_sessions WHERE uid=${user.uid}
    AND expires_at>now() AND last_seen>now()-interval '30 minutes' ORDER BY last_seen DESC`);
    const {
      rows: [factor],
    } = await db.execute(
      sql`SELECT jsonb_array_length(recovery_hashes) as remaining FROM account_mfa WHERE uid=${user.uid}`,
    );
    res.json({
      sessions,
      enabled: usesEmailOtp(user) || !!factor,
      emailOtp: usesEmailOtp(user),
      remaining: factor?.remaining ?? 0,
      available: usesEmailOtp(user) || (!!process.env.MFA_ENCRYPTION_KEY && !user.isDemo),
      mandatory: mandatory(user),
    });
  } catch (error) {
    next(error);
  }
});
accountSecurity.post('/revoke', async (req: AuthRequest, res, next) => {
  try {
    const id = z.union([z.string().uuid(), z.literal('others')]).safeParse(req.body?.id);
    if (!id.success) return res.sendStatus(400);
    const user = req.authUser!;
    const count = await db.transaction(async (tx) => {
      const removed = await tx.execute(sql`DELETE FROM login_sessions WHERE uid=${user.uid}
      AND token_hash<>${digest(requestToken(req)!)} AND ${id.data === 'others' ? sql`TRUE` : sql`session_id=${id.data}`}`);
      if (removed.rowCount)
        await recordAuditLog(
          {
            userUid: user.uid,
            userName: user.name,
            userRole: user.roleCode,
            action: 'REVOKE_SESSION',
            entityType: 'AUTH',
            entityId: user.uid,
            description: 'Sesi perangkat dicabut.',
            metadata: { count: removed.rowCount },
          },
          tx,
        );
      return removed.rowCount;
    });
    res.json({ count });
  } catch (error) {
    next(error);
  }
});
const body = z
  .object({
    action: z.enum(['setup', 'enable', 'replace', 'disable', 'codes', 'password']),
    password: z.string().min(1).max(1024),
    code: z.string().trim().max(32).optional(),
    ticket: z.string().max(1024).optional(),
    newCode: z
      .string()
      .regex(/^\d{6}$/)
      .optional(),
    newPassword: passwordPolicy.optional(),
  })
  .strict();

accountSecurity.post('/change', async (req: AuthRequest, res) => {
  const parsed = body.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Periksa kata sandi dan kode verifikasi.' });
  const { action, password, code, ticket, newCode, newPassword } = parsed.data;
  const actor = req.authUser!;
  const bad = (error: string, status = 400) => ({ error, status });
  try {
    const result = await db.transaction(async (tx) => {
      const [user] = await tx.select().from(users).where(eq(users.uid, actor.uid)).for('update');
      const current = digest(requestToken(req)!);
      if (!user?.isActive || user.isDemo || !verifyPassword(password, user.passwordHash))
        return bad('Kata sandi saat ini tidak sesuai.', 403);
      if (
        !(
          await tx.execute(
            sql`SELECT 1 FROM login_sessions WHERE token_hash=${current} AND uid=${user.uid} AND expires_at>now()`,
          )
        ).rowCount
      )
        return bad('Sesi berakhir.', 401);
      if (usesEmailOtp(user) && action !== 'password') return bad('Verifikasi email wajib untuk akun ini.', 403);
      if (action === 'setup') {
        if (!process.env.MFA_ENCRYPTION_KEY) return bad('MFA belum tersedia.');
        return { setup: setup(user) };
      }
      if (action === 'disable' && mandatory(user)) return bad('MFA wajib untuk akun ini.', 403);
      if (action === 'password' && (!newPassword || newPassword === password))
        return bad('Gunakan kata sandi baru yang berbeda.');
      const factor = usesEmailOtp(user) ? await emailFactor(user, 'password', code) : await checkFactor(tx, user, code);
      if (factor === 'email') return { emailOtp: true };
      if (factor === 'unavailable') return bad('Verifikasi tidak tersedia. Hubungi pengelola server.', 503);
      if (factor === 'blocked') return bad('Tunggu 5 menit sebelum mencoba lagi.', 429);
      if (factor !== 'off' && factor !== 'totp' && factor !== 'recovery' && factor !== 'verified')
        return bad('Kode verifikasi salah, telah dipakai, atau kedaluwarsa.', 403);
      if (factor === 'off' && action !== 'enable' && action !== 'password') return bad('MFA belum aktif.');
      let codes: string[] | undefined;
      if (action === 'enable' || action === 'replace') {
        if ((action === 'enable') !== (factor === 'off') || !ticket || !newCode)
          return bad('Ulangi pengaturan MFA.');
        if (action === 'replace') await tx.execute(sql`DELETE FROM account_mfa WHERE uid=${user.uid}`);
        const issued = await enroll(tx, user, ticket, newCode);
        if (!issued) throw Error('invalid setup');
        codes = issued;
      } else if (action === 'disable') {
        await tx.execute(sql`DELETE FROM account_mfa WHERE uid=${user.uid}`);
      } else if (action === 'codes') {
        const fresh = recoveryCodes();
        codes = fresh.codes;
        await tx.execute(
          sql`UPDATE account_mfa SET recovery_hashes=${fresh.hashes}::jsonb WHERE uid=${user.uid}`,
        );
      } else if (action === 'password') {
        await tx
          .update(users)
          .set({ passwordHash: hashPassword(newPassword!), updatedAt: new Date() })
          .where(eq(users.uid, user.uid));
      }
      await tx.execute(sql`UPDATE users SET revoked_before=clock_timestamp() WHERE uid=${user.uid}`);
      await tx.execute(sql`DELETE FROM login_sessions WHERE uid=${user.uid}`);
      await tx.execute(sql`DELETE FROM password_resets WHERE uid=${user.uid}`);
      await recordAuditLog(
        {
          userUid: user.uid,
          userName: user.name,
          userRole: user.roleCode,
          entityType: 'AUTH',
          entityId: user.uid,
          action: action === 'password' ? 'CHANGE_PASSWORD' : 'MFA_' + action.toUpperCase(),
          description: 'Pengaturan keamanan akun diperbarui.',
        },
        tx,
      );
      return { ok: true, codes };
    });
    if ('error' in result) return res.status(result.status).json({ error: result.error });
    res.json(result);
  } catch (error) {
    if (error instanceof Error && error.message === 'invalid setup')
      return res.status(400).json({ error: 'Kode baru salah atau pengaturan kedaluwarsa.' });
    res.status(500).json({ error: 'Pengaturan keamanan gagal diperbarui.' });
  }
});
