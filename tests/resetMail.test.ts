import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resetMailConfig } from '../src/lib/resetMailConfig.ts';

const env = {
  NODE_ENV: 'production',
  APP_URL: 'https://surat.example.org/',
  RESET_EMAIL_FROM: 'reset@example.org',
  RESET_MAIL_PROVIDER: 'resend',
  TENANT_RESET_SMTP: '',
  RESEND_API_KEY: 'test-key',
};

test('reset links use the configured HTTPS origin', () => {
  assert.equal(resetMailConfig(env)?.origin, 'https://surat.example.org');
  for (const APP_URL of [
    'https://localhost',
    'http://surat.example.org',
    'https://user@host',
    'https://host/path',
    'https://host?query',
    'https://host/#fragment',
    'invalid',
  ]) {
    assert.equal(resetMailConfig({ ...env, APP_URL }), undefined);
  }
  assert.equal(
    resetMailConfig({ ...env, NODE_ENV: 'development', APP_URL: 'http://127.0.0.1:3000' })?.origin,
    'http://127.0.0.1:3000',
  );
});

test('reset mail requires a single valid sender and server key', () => {
  for (const RESET_EMAIL_FROM of ['', 'bad', 'a@example.org\nb@example.org']) {
    assert.equal(resetMailConfig({ ...env, RESET_EMAIL_FROM }), undefined);
  }
  assert.equal(resetMailConfig({ ...env, RESEND_API_KEY: ' ' }), undefined);
});

test('Gmail is the default and only the exact tenant can use its own SMTP account', () => {
  const gmail = {
    APP_URL: env.APP_URL,
    GMAIL_APP_PASSWORD: 'aaaa bbbb cccc dddd',
    TENANT_RESET_SMTP: JSON.stringify({
      beta: { from: 'admin@beta.example', password: 'test', host: 'smtp.beta.example', port: 587 },
      broken: { from: 'invalid' },
    }),
  };
  for (const slug of ['main', 'beta-2', 'constructor']) {
    const config = resetMailConfig(gmail, slug);
    assert.ok(config?.provider === 'smtp');
    assert.equal(config.from, 'pinus.admin888@gmail.com');
    assert.equal(config.host, 'smtp.gmail.com');
    assert.equal(config.password, 'aaaabbbbccccdddd');
  }
  assert.equal(resetMailConfig(gmail, 'beta')?.from, 'admin@beta.example');
  assert.equal(resetMailConfig(gmail, 'broken'), undefined);
  assert.equal(resetMailConfig({ ...gmail, GMAIL_APP_PASSWORD: '' }, 'main'), undefined);
  assert.equal(resetMailConfig({ ...gmail, TENANT_RESET_SMTP: '{' }, 'main'), undefined);
});
