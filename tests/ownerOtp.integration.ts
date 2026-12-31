import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
const {QA_PORT, QA_EMAIL: email, QA_MAIN_PASSWORD: password} = process.env;
assert(process.env.QA_E2E === 'disposable' && QA_PORT && /^\d+$/.test(QA_PORT) && email && password);
const outbox = () => readFileSync('otp-outbox','utf8').trim().split('\n');
async function api(path:string, status:number, body?:object, token?:string, tenant='main') {
  const r = await fetch('http://127.0.0.1:' + QA_PORT + '/api/' + path, {
    method: body ? 'POST' : 'GET', redirect:'error', body:JSON.stringify(body),
    headers:{'Content-Type':'application/json','X-Surat-Tenant':tenant,...(token ? {Authorization:'Bearer '+token} : {})},
  });
  assert.equal(r.status,status,path+' HTTP '+r.status);
  return r.json();
}
const creds = { email, password };
await api('auth/login',401,{email,password:'wrong'});
await api('auth/login',400,{googleToken:'rejected'});
assert.equal((await api('auth/login',202,creds,undefined,'beta')).challenge,'setup');
assert(!existsSync('otp-outbox'));
assert.deepEqual(await api('auth/login',202,creds),{challenge:'email'});
await api('auth/login',202,creds);
assert.equal(outbox().length,1);
const code = outbox()[0];
await api('auth/login',401,{...creds,code:'invalid'});
const {token} = await api('auth/login',200,{...creds,code});
assert(token);
await api('auth/login',401,{...creds,code});
assert((await api('auth/me',200,undefined,token)).user.platformOperator);
assert((await api('security',200,undefined,token)).emailOtp);
await api('security/change',403,{action:'disable',password},token);
const change = {action:'password',password,newPassword:randomUUID()};
assert((await api('security/change',200,change,token)).emailOtp);
assert.equal(outbox().length,2);
await api('security/change',200,{...change,code:outbox()[1]},token);
await api('auth/me',401,undefined,token);
await api('auth/login',401,creds);
assert.equal((await api('auth/login',202,{email,password:change.newPassword})).challenge,'email');
console.log('Owner OTP login, password change, revocation, replay and tenant isolation passed');
