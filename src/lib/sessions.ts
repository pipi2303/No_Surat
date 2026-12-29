import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db, pool } from '../db/index.ts';

function digest(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

export async function issueSession(uid: string, tx: Pick<typeof db, 'execute'>) {
  const token = 'session_' + randomBytes(32).toString('hex');
  await tx.execute(sql`DELETE FROM login_sessions WHERE expires_at <= now()`);
  await tx.execute(sql`INSERT INTO login_sessions(token_hash, uid, expires_at)
    VALUES (${digest(token)}, ${uid}, now() + interval '8 hours')`);
  return token;
}

export async function sessionUser(token: string): Promise<string | undefined> {
  const { rows } = await pool.query(
    'SELECT uid FROM login_sessions WHERE token_hash = $1 AND expires_at > now()', [digest(token)]
  );
  return rows[0]?.uid;
}

export async function revokeSession(token: string) {
  await pool.query('DELETE FROM login_sessions WHERE token_hash = $1', [digest(token)]);
}
