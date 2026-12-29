import { createTransport } from 'nodemailer';
import { mock } from 'node:test';
// Use an empty disposable PostgreSQL database. See ops/README.md.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Request, Response as ExpressResponse } from 'express';
import { pool, ensureSchema } from '../src/db/index.ts';
import { migrateTenancy, resolveTenant, withTenant } from '../src/db/tenancy.ts';
import { forgotPassword, resetPassword } from '../src/middleware/passwordReset.ts';
import { hashPassword, verifyPassword } from '../src/db/repository.ts';

assert.equal(process.env.SQL_HOST, '127.0.0.1');
assert.equal(process.env.SQL_DB_NAME, 'nosurat_reset_test');
const email = 'user@example.org';
const password = randomUUID();
const outbox: string[] = [];
let fail = false;
Object.assign(process.env, {
  APP_URL: 'https://surat.example.org',
  RESET_EMAIL_FROM: 'reset@example.org',
  RESET_MAIL_PROVIDER: 'resend',
  TENANT_RESET_SMTP: '',
  RESEND_API_KEY: 'test-key',
});
globalThis.fetch = async (url, init) => {
  assert.equal(url, 'https://api.resend.com/emails');
  const body = JSON.parse(String(init?.body));
  assert.deepEqual(body.to, [email]);
  outbox.push(body.text);
  return new Response('{}', { status: fail ? 502 : 200 });
};
const response = { sendStatus: (status: number) => status } as unknown as ExpressResponse;
async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await delay(25);
  }
  throw Error('Timed out waiting for simulated mail or cleanup');
}
try {
  assert.equal((await pool.query("SELECT to_regclass('public.users') AS existing")).rows[0].existing, null);
  await ensureSchema(pool);
  await migrateTenancy(pool);
  await pool.query("INSERT INTO tenants(slug) VALUES ('beta')");
  await pool.query(
    `INSERT INTO users(tenant_id,uid,name,email,password_hash,role_code)
    SELECT id,slug,slug,$1,$2,CASE WHEN slug='main' THEN 'SUPER_ADMIN' ELSE 'STAFF' END FROM tenants`,
    [email, hashPassword(randomUUID())],
  );
  const main = (await resolveTenant(pool, 'main'))!;
  const beta = (await resolveTenant(pool, 'beta'))!;
  const request = (tenant: typeof main) =>
    withTenant(tenant, () => forgotPassword({ body: { email } } as Request, response));
  const redeem = (tenant: typeof main, token: string) =>
    withTenant(tenant, () => resetPassword({ body: { password, token } } as Request, response));
  async function issue(tenant: typeof main) {
    const before = outbox.length;
    assert.equal(request(tenant), 202);
    await until(() => outbox.length === before + 1);
    const url = outbox[before].split('\n\n')[1];
    assert.ok(url.startsWith('https://surat.example.org/#reset/' + tenant.slug + '/'));
    return url.split('/').pop()!;
  }
  fail = true;
  const failed = await issue(main);
  await until(async () => (await pool.query('SELECT 1 FROM password_resets')).rowCount === 0);
  assert.equal(await redeem(main, failed), 400);
  fail = false;
  const expired = await issue(main);
  await pool.query('UPDATE password_resets SET expires_at=now()');
  assert.equal(await redeem(main, expired), 400);
  Object.assign(process.env, {
    RESET_MAIL_PROVIDER: 'gmail',
    GMAIL_USER: '',
    GMAIL_APP_PASSWORD: 'test-secret',
    TENANT_RESET_SMTP: JSON.stringify({ beta: { from: 'reset@beta.example', password: 'test-secret' } }),
  });
  const senders: string[] = [];
  mock.method(
    Object.getPrototypeOf(createTransport({ jsonTransport: true })),
    'sendMail',
    async (message: { from: string; to: string[]; text: string }) => {
      assert.deepEqual(message.to, [email]);
      senders.push(message.from);
      outbox.push(message.text);
    },
  );
  for (const tenant of [main, beta]) {
    const token = await issue(tenant);
    await pool.query(
      "INSERT INTO login_sessions(tenant_id,uid,token_hash,expires_at) VALUES ($1,$2,$3,now()+interval '1 hour')",
      [tenant.id, tenant.slug, randomUUID()],
    );
    assert.equal(await redeem(tenant === main ? beta : main, token), 400);
    assert.deepEqual((await Promise.all([redeem(tenant, token), redeem(tenant, token)])).sort(), [204, 400]);
    assert.equal(await redeem(tenant, token), 400);
    const result = await pool.query('SELECT password_hash FROM users WHERE tenant_id=$1', [tenant.id]);
    assert.ok(verifyPassword(password, result.rows[0].password_hash));
  }
  assert.equal((await pool.query('SELECT 1 FROM login_sessions')).rowCount, 0);
  assert.equal((await pool.query("SELECT 1 FROM audit_logs WHERE action='PASSWORD_RESET'")).rowCount, 2);
  assert.deepEqual(senders, ['pinus.admin888@gmail.com', 'reset@beta.example']);
  console.log('Password recovery integration checks passed');
} finally {
  await pool.end();
}
