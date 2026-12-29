import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../public/', import.meta.url);
const origin = 'https://nosurat.test';
const handlers = {};
const cached = [];
const cache = {
  addAll: paths => cached.push(...paths),
  match: path => cached.includes(path) ? path : undefined,
};
vm.runInNewContext(await readFile(new URL('sw.js', root), 'utf8'), {
  URL,
  self: { location: { origin }, addEventListener: (name, handler) => { handlers[name] = handler; } },
  caches: { open: async () => cache },
  fetch: async () => { throw new Error('offline'); },
});

function request(path, method = 'GET', authenticated = false) {
  let response;
  handlers.fetch({
    request: { method, mode: 'navigate', headers: { has: () => authenticated }, url: new URL(path, origin).href },
    respondWith: value => { response = value; },
  });
  return response;
}

test('PWA only precaches public resources and serves an offline landing page', async () => {
  let install;
  handlers.install({ waitUntil: value => { install = value; } });
  await install;
  assert.deepEqual(cached.slice().sort(), [
    '/apple-touch-icon.png', '/icon-192.png', '/icon-512.png', '/icon-maskable.png',
    '/manifest.webmanifest', '/offline.html',
  ]);
  for (const path of cached) await readFile(new URL(path.slice(1), root));
  assert.equal(await request('/'), '/offline.html');
});

test('PWA leaves private requests and writes to the network', () => {
  for (const path of ['/api/letters', '/api/attachments/5/download', '/api/auth/me', '/api/reports']) {
    assert.equal(request(path), undefined);
  }
  assert.equal(request('/', 'POST'), undefined);
  assert.equal(request('/', 'GET', true), undefined);
  assert.equal(request('https://other.test/'), undefined);
});
