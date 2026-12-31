import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { currentTenant } from '../db/tenancy.ts';
import { resetMailConfig } from './resetMailConfig.ts';
import { sendMail } from './sendMail.ts';

type Identity = { uid: string; email: string; isDemo: boolean; roleCode: string };
const recipient = 'pinus.admin888@gmail.com';
export function usesEmailOtp(user: Identity) {
  return process.env.OWNER_EMAIL_OTP === 'true' && user.uid === process.env.PLATFORM_OWNER_UID &&
    !user.isDemo && user.roleCode === 'SUPER_ADMIN' &&
    user.email.toLowerCase() === recipient && currentTenant().slug === 'main';
}

export function validateOwnerOtp(env: NodeJS.ProcessEnv = process.env) {
  const enabled = env.OWNER_EMAIL_OTP ?? 'false';
  if (!['false', 'true'].includes(enabled)) throw Error('OWNER_EMAIL_OTP tidak valid.');
  if (enabled === 'true' && (!env.PLATFORM_OWNER_UID?.trim() || !resetMailConfig(env, 'main'))) {
    throw Error('OTP pemilik memerlukan UID dan konfigurasi email yang valid.');
  }
}

type Purpose = 'login' | 'password';
type Entry = { digest: Buffer; sent: number; attempts: number; blockedUntil: number };
// One app process, one designated account. Restart invalidates outstanding codes.
const pending = new Map<Purpose, Entry>();
const key = randomBytes(32);
export async function emailFactor(
  user: Identity & { passwordHash: string },
  purpose: Purpose, code?: string,
) {
  if (!usesEmailOtp(user)) return 'unavailable';
  const now = Date.now();
  const entry = pending.get(purpose);
  const digest = (value: string) => createHmac('sha256', key)
    .update(JSON.stringify([currentTenant().id, user.uid, user.passwordHash, purpose, value])).digest();
  if (entry && entry.blockedUntil > now) return 'blocked';
  if (code !== undefined) {
    if (!entry || now - entry.sent >= 300000) return 'invalid';
    if (!timingSafeEqual(digest(code), entry.digest)) {
      if (++entry.attempts >= 5) {
        entry.blockedUntil = now + 300000;
        return 'blocked';
      }
      return 'invalid';
    }
    pending.delete(purpose);
    return 'verified';
  }
  if (entry && now - entry.sent < 60000) return 'email';
  const config = resetMailConfig(process.env, currentTenant().slug);
  if (!config) return 'unavailable';
  const otp = randomInt(1000000).toString().padStart(6, '0');
  const action = purpose === 'login' ? 'masuk ke Office Letter System' : 'mengubah kata sandi Office Letter System';
  try {
    await sendMail(config, {
      from: config.from, to: [recipient], subject: 'Verifikasi Office Letter System',
      text: 'Kode untuk ' + action + ' adalah ' + otp + '. Berlaku 5 menit untuk satu kali penggunaan. Jangan bagikan kode ini.',
    });
  } catch {
    return 'unavailable';
  }
  pending.set(purpose, { digest: digest(otp), sent: now, attempts: 0, blockedUntil: 0 });
  return 'email';
}
