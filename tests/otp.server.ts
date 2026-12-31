// Loaded only by the isolated local integration runner. Never call a real mail provider.
import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
assert.equal(process.env.SQL_DB_NAME, 'qa_otp');
assert.equal(process.env.SQL_HOST, '127.0.0.1');
assert.equal(process.env.RESEND_API_KEY, 'disposable');
globalThis.fetch = async (url, init) => {
  assert.equal(url, 'https://api.resend.com/emails');
  const msg = JSON.parse(String(init?.body));
  assert.deepEqual(msg.to, ['pinus.admin888@gmail.com']);
  const code = msg.text.match(/\b[0-9]{6}\b/)?.[0];
  assert(code);
  appendFileSync('otp-outbox', code + '\n', {mode: 0o600});
  return new Response('{}');
};
await import('../server.ts');
