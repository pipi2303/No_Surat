import { usesEmailOtp } from './emailOtp.ts';
import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto';
import { Secret, TOTP } from 'otpauth';
import { sql } from 'drizzle-orm';
import type { db } from '../db/index.ts';
import { currentTenant } from '../db/tenancy.ts';

type Tx = Pick<typeof db, 'execute'>;
type Identity = { uid: string; email: string; roleCode: string; isDemo: boolean };
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
function key() {
  const value = process.env.MFA_ENCRYPTION_KEY;
  if (!value || !/^[0-9a-f]{64}$/i.test(value))
    throw Error('MFA_ENCRYPTION_KEY harus berupa 32 byte acak dalam format hex.');
  return Buffer.from(value, 'hex');
}
export function validateMfaConfig() {
  const policy = process.env.MFA_REQUIRE_ADMINS || 'auto';
  if (!['auto', 'true', 'false'].includes(policy)) throw Error('MFA_REQUIRE_ADMINS tidak valid.');
  if (process.env.MFA_ENCRYPTION_KEY || policy === 'true') key();
  else console.warn('MFA belum dikonfigurasi. Tetapkan MFA_ENCRYPTION_KEY sebelum produksi.');
}
export function mandatory(user: Identity) {
  if (usesEmailOtp(user)) return true;
  return (
    !user.isDemo &&
    user.roleCode === 'SUPER_ADMIN' &&
    process.env.MFA_REQUIRE_ADMINS !== 'false' &&
    (!!process.env.MFA_ENCRYPTION_KEY || process.env.MFA_REQUIRE_ADMINS === 'true')
  );
}
function seal(value: string, context: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  cipher.setAAD(Buffer.from(context));
  return Buffer.concat([iv, cipher.update(value, 'utf8'), cipher.final(), cipher.getAuthTag()]).toString(
    'base64url',
  );
}
function open(token: string, context: string) {
  const data = Buffer.from(token, 'base64url');
  const cipher = createDecipheriv('aes-256-gcm', key(), data.subarray(0, 12));
  cipher.setAAD(Buffer.from(context));
  cipher.setAuthTag(data.subarray(-16));
  return Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]).toString('utf8');
}
const context = (uid: string) => currentTenant().id + ':' + uid;
function totp(user: Identity, secret: string) {
  return new TOTP({
    issuer: 'Office Letter System',
    label: currentTenant().slug + ' / ' + user.email,
    secret,
    period: 30,
    digits: 6,
    algorithm: 'SHA1',
  });
}
function step(user: Identity, secret: string, code: string) {
  if (!/^\d{6}$/.test(code)) return null;
  const timestamp = Date.now();
  const delta = totp(user, secret).validate({ token: code, window: 1, timestamp });
  return delta === null ? null : Math.floor(timestamp / 30000) + delta;
}
export function setup(user: Identity) {
  const secret = new Secret({ size: 20 }).base32;
  const ticket = seal(JSON.stringify({ secret, exp: Date.now() + 600000 }), 'setup:' + context(user.uid));
  return { secret, uri: totp(user, secret).toString(), ticket };
}
export function recoveryCodes() {
  const codes = Array.from({ length: 8 }, () => randomBytes(10).toString('hex').match(/.{5}/g)!.join('-'));
  return { codes, hashes: JSON.stringify(codes.map((c) => hash(c.replaceAll('-', '')))) };
}
export async function enroll(tx: Tx, user: Identity, ticket: string, code: string) {
  let data: { secret: string; exp: number };
  try {
    data = JSON.parse(open(ticket, 'setup:' + context(user.uid)));
  } catch {
    return null;
  }
  if (data.exp < Date.now()) return null;
  const current = step(user, data.secret, code);
  if (current === null) return null;
  const { codes, hashes } = recoveryCodes();
  const secret = seal(data.secret, 'active:' + context(user.uid));
  const inserted =
    await tx.execute(sql`INSERT INTO account_mfa(uid,encrypted_secret,recovery_hashes,last_step)
    VALUES(${user.uid},${secret},${hashes}::jsonb,${current}) ON CONFLICT DO NOTHING`);
  if (!inserted.rowCount) return null;
  await tx.execute(sql`DELETE FROM login_sessions WHERE uid=${user.uid}`);
  await tx.execute(sql`DELETE FROM password_resets WHERE uid=${user.uid}`);
  await tx.execute(sql`UPDATE users SET revoked_before=clock_timestamp() WHERE uid=${user.uid}`);
  return codes;
}
export async function checkFactor(tx: Tx, user: Identity, code?: string) {
  const {
    rows: [row],
  } = await tx.execute<{
    encrypted_secret: string;
    last_step: string;
    recovery_hashes: string[];
    blocked: boolean;
  }>(sql`
    SELECT encrypted_secret,last_step,recovery_hashes,blocked_until>now() AS blocked FROM account_mfa
    WHERE uid=${user.uid} FOR UPDATE`);
  if (!row) return 'off';
  if (!process.env.MFA_ENCRYPTION_KEY) return 'unavailable';
  if (row.blocked) return 'blocked';
  if (!code) return 'required';
  const normalized = code.trim().toLowerCase().replaceAll('-', '');
  const current = step(user, open(row.encrypted_secret, 'active:' + context(user.uid)), normalized);
  const digest = hash(normalized);
  const recovery = row.recovery_hashes.includes(digest);
  if (!recovery && (current === null || current <= Number(row.last_step))) {
    await tx.execute(sql`UPDATE account_mfa SET failures=(failures+1)%5,
      blocked_until=CASE WHEN failures>=4 THEN now()+interval '5 minutes' ELSE NULL END WHERE uid=${user.uid}`);
    return 'invalid';
  }
  await tx.execute(sql`UPDATE account_mfa SET failures=0,blocked_until=NULL,
    last_step=coalesce(${current}::bigint,last_step),recovery_hashes=recovery_hashes - ${digest}::text WHERE uid=${user.uid}`);
  return recovery ? 'recovery' : 'totp';
}
