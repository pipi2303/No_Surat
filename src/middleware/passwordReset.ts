import { createTransport } from 'nodemailer';
import { resetMailConfig } from '../lib/resetMailConfig.ts';
import { createHash, randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import { currentTenant } from '../db/tenancy.ts';
import { hashPassword, recordAuditLog } from '../db/repository.ts';

const digest = (token: string) => createHash('sha256').update(token).digest('hex');

async function sendReset(email: string, config: NonNullable<ReturnType<typeof resetMailConfig>>) {
  const { slug } = currentTenant();
  const token = randomBytes(32).toString('hex');
  const hash = digest(token);
  const issued = await db.transaction(async (tx) => {
    const {
      rows: [user],
    } = await tx.execute(sql`SELECT uid FROM users WHERE email=${email}
      AND is_active AND NOT is_demo AND password_hash <> '' FOR UPDATE`);
    if (!user || (slug === 'main' && user.uid === process.env.PLATFORM_OWNER_UID)) return false;
    const result = await tx.execute(sql`INSERT INTO password_resets(uid,email,token_hash,expires_at)
      VALUES (${user.uid},${email},${hash},now()+interval '15 minutes')
      ON CONFLICT (tenant_id,uid) DO UPDATE SET token_hash=excluded.token_hash,
        email=excluded.email,expires_at=excluded.expires_at
      WHERE password_resets.expires_at <= now()+interval '13 minutes'`);
    return result.rowCount === 1;
  });
  if (!issued) return;
  const link = config.origin + '/#reset/' + slug + '/' + token;
  const message = {
    from: config.from,
    to: [email],
    subject: 'Reset your No Surat password (' + slug + ')',
    text:
      'Use this link to reset your No Surat password for ' +
      slug +
      '. It expires in 15 minutes and works once.\n\n' +
      link +
      '\n\nIf you did not request this, ignore this email. Never share this link.',
  };
  try {
    if (config.provider === 'smtp') {
      const transport = createTransport({
        host: config.host,
        port: config.port,
        secure: config.port === 465,
        requireTLS: true,
        auth: { user: config.from, pass: config.password },
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 20000,
        disableFileAccess: true,
        disableUrlAccess: true,
      });
      await transport.sendMail(message);
    } else {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        headers: { Authorization: 'Bearer ' + config.key, 'Content-Type': 'application/json' },
        body: JSON.stringify(message),
      });
      if (!response.ok) throw new Error('Delivery rejected');
    }
  } catch {
    await db.execute(sql`DELETE FROM password_resets WHERE token_hash=${hash}`);
    console.error('Password reset delivery failed', config.provider);
  }
}

export function forgotPassword(req: Request, res: Response) {
  const parsed = z.string().trim().email().max(254).safeParse(req.body?.email);
  if (!parsed.success) return res.sendStatus(400);
  const config = resetMailConfig(process.env, currentTenant().slug);
  if (!config) return res.sendStatus(503);
  // Keep response timing independent of account lookup and provider latency.
  void sendReset(parsed.data.toLowerCase(), config).catch(() =>
    console.error('Password reset issuance failed'),
  );
  return res.sendStatus(202);
}

export async function resetPassword(req: Request, res: Response) {
  const input = z
    .object({
      token: z.string().regex(/^[a-f0-9]{64}$/),
      password: z
        .string()
        .min(12)
        .max(128)
        .refine((p) => p.trim().length >= 12),
    })
    .safeParse(req.body);
  if (!input.success) return res.sendStatus(400);
  try {
    const ok = await db.transaction(async (tx) => {
      const hash = digest(input.data.token);
      const {
        rows: [user],
      } = await tx.execute<{ uid: string; name: string; role_code: string }>(sql`
        SELECT u.uid,u.name,u.role_code FROM users u JOIN password_resets r
        ON u.tenant_id=r.tenant_id AND u.uid=r.uid AND u.email=r.email
        WHERE r.token_hash=${hash} AND u.is_active AND NOT u.is_demo FOR UPDATE OF u`);
      if (!user || (currentTenant().slug === 'main' && user.uid === process.env.PLATFORM_OWNER_UID))
        return false;
      const consumed = await tx.execute(
        sql`DELETE FROM password_resets WHERE token_hash=${hash} AND expires_at>clock_timestamp()`,
      );
      if (!consumed.rowCount) return false;
      await tx.execute(sql`UPDATE users SET password_hash=${hashPassword(input.data.password)},
        revoked_before=clock_timestamp(),updated_at=now() WHERE uid=${user.uid}`);
      await tx.execute(sql`DELETE FROM login_sessions WHERE uid=${user.uid}`);
      await recordAuditLog(
        {
          userUid: user.uid,
          userName: user.name,
          userRole: user.role_code,
          action: 'PASSWORD_RESET',
          entityType: 'AUTH',
          entityId: user.uid,
          description: 'Kata sandi diatur ulang melalui email.',
        },
        tx,
      );
      return true;
    });
    return res.sendStatus(ok ? 204 : 400);
  } catch {
    console.error('Password reset failed');
    return res.sendStatus(500);
  }
}
