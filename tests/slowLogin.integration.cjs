// Simulate a slow master read and a transient service outage in an isolated browser.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { QA_E2E, QA_EMAIL, QA_MAIN_PASSWORD, QA_PORT } = process.env;
assert(QA_E2E === 'disposable' && QA_EMAIL && QA_MAIN_PASSWORD && /^\d+$/.test(QA_PORT));
const origin = 'http://127.0.0.1:'+QA_PORT;

(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({serviceWorkers:'block'});
    const counts = new Map();
    page.on('request', req => {
      const path = new URL(req.url()).pathname;
      counts.set(path, (counts.get(path) ?? 0)+1);
    });
    let release;
    const slow = new Promise(resolve => { release = resolve; });
    let attempt = 0;
    await page.route('**/api/master-bundle', async route => {
      if (++attempt === 1) {
        await slow;
        await route.fulfill({status:503,json:{error:'Simulasi layanan sibuk'}});
      } else if (attempt === 3) {
        await route.fulfill({status:401,json:{error:'Sesi berakhir'}});
      } else {
        await route.continue();
      }
    });
    await page.goto(origin);
    const email = page.getByLabel('Email Pengguna');
    await email.fill(QA_EMAIL);
    await page.locator('#login-password').fill(QA_MAIN_PASSWORD);
    const button = name => page.getByRole('button',{name,exact:true});
    await button('Masuk ke Aplikasi').click();
    await page.getByText(/Koneksi lambat/).waitFor();
    assert.equal(await page.locator('aside').count(),0);
    release();
    const retry = button('Coba lagi');
    await retry.waitFor();
    assert.equal(attempt,1);
    await retry.click();
    await button('Semua Arsip Surat').waitFor();
    assert.equal(counts.get('/api/auth/login'),1);
    assert.equal(attempt,2);
    assert.equal(counts.get('/api/auth/demo-accounts') ?? 0,0);
    await page.reload();
    await email.waitFor();
    assert.equal(attempt,3);
    assert.equal(await retry.count(),0);
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('surat.session')),null);
    console.log('Slow startup, manual 503 retry, one login and expired session passed');
  } finally {
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
