import assert from 'node:assert/strict';

const base = 'http://127.0.0.1:' + Number(process.env.QA_PORT || 34129);
const health = await fetch(base + '/api/health');
assert.equal(health.status, 200);
assert.deepEqual(await health.json(), {status:'ok'});
assert.equal(health.headers.get('x-powered-by'), null);
assert.match(health.headers.get('cache-control') ?? '', /no-store/);
assert.doesNotMatch(health.headers.get('content-security-policy') ?? '', /unsafe-eval/);
for (const [path, origin, body, expected] of [
  ['/api/nonexistent', '', '', 404],
  ['/api/auth/login', 'https://unlisted.invalid', '{}', 403],
  ['/api/auth/login', process.env.APP_URL!, '{', 400],
  ['/api/auth/login', process.env.APP_URL!, JSON.stringify('x'.repeat(17000)), 413],
] as const) {
  const response = await fetch(base + path, body ? {
    method:'POST', headers:{Origin:origin,'Content-Type':'application/json'}, body,
  } : {});
  assert.equal(response.status, expected);
  assert.equal(typeof (await response.json()).error, 'string');
}
console.log('Production API PASS');
