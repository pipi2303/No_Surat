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
  const { rows } = await db.execute<{ uid: string; provider: string; verified: boolean }>(sql`
    UPDATE login_sessions SET last_seen=now() WHERE token_hash=${digest(token)}
    AND expires_at>now() AND last_seen>now()-interval '30 minutes'
    RETURNING uid,provider,verified`);
  return rows[0];
}

export async function revokeSession(token: string) {
  await db.execute(sql`DELETE FROM login_sessions WHERE token_hash = ${digest(token)}`);
}
