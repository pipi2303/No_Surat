import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db } from '../db/index.ts';

export function digest(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

export async function issueSession(
  uid: string,
  tx: Pick<typeof db, 'execute'>,
  device = '',
  provider = 'password',
  verified = false,
) {
  const token = 'session_' + randomBytes(32).toString('hex');
  await tx.execute(
    sql`DELETE FROM login_sessions WHERE expires_at <= now() OR last_seen <= now()-interval '30 minutes'`,
  );
  await tx.execute(sql`INSERT INTO login_sessions(token_hash,uid,expires_at,device,provider,verified)
    VALUES (${digest(token)},${uid},now()+interval '8 hours',${device.slice(0, 180)},${provider},${verified})`);
  return token;
}

export async function activeSession(token: string) {
  // One tenant-scoped statement refreshes the session and reads current access.
  const { rows } = await db.execute<{
    uid: string; provider: string; verified: boolean; id: number; name: string; email: string;
    roleCode: string; departmentId: number | null; isActive: boolean; isDemo: boolean;
    customRoleId: string | null;
  }>(sql`
    UPDATE login_sessions AS s SET last_seen=now()
    FROM users AS u
    WHERE s.token_hash=${digest(token)} AND s.expires_at>now()
      AND s.last_seen>now()-interval '30 minutes'
      AND u.tenant_id=s.tenant_id AND u.uid=s.uid
    RETURNING s.uid,s.provider,s.verified,u.id,u.name,u.email,u.role_code AS "roleCode",
      u.department_id AS "departmentId",u.is_active AS "isActive",u.is_demo AS "isDemo",
      u.custom_role_id AS "customRoleId"`);
  return rows[0];
}

export async function revokeSession(token: string) {
  await db.execute(sql`DELETE FROM login_sessions WHERE token_hash = ${digest(token)}`);
}
