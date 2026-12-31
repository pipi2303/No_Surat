// Run only against a disposable production build with a seeded archive and Playwright.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { QA_EMAIL, QA_MAIN_PASSWORD, QA_PORT } = process.env;
assert(QA_EMAIL && QA_MAIN_PASSWORD && /^\d+$/.test(QA_PORT || ''));

async function check(page) {
  const size = async (width, height = 800) => {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  await page.goto('http://127.0.0.1:' + QA_PORT);
  await page.getByLabel('Email Pengguna').fill(QA_EMAIL);
  await page.locator('#login-password').fill(QA_MAIN_PASSWORD);
  await page.getByText('Masuk ke Aplikasi').click();
  const nav = page.locator('aside nav button');
  await nav.first().waitFor();
  const labels = await nav.allTextContents();
  for (const label of [...labels, 'Keamanan Akun']) {
    await size(1440);
    const button = page.locator('aside').getByRole('button', {name:label.trim(),exact:true});
    await button.click();
    await page.locator('aside [aria-current="page"]').waitFor();
    await page.locator('main').getByText('Memuat halaman…',{exact:true}).waitFor({state:'hidden'});
    assert.equal(await page.locator('main').getByText(/Halaman gagal dimuat/).count(),0,label);
    for (const width of [1440,1024,390,320]) {
      await size(width);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), label + ' ' + width);
    }
  }
  const menu = page.getByRole('button',{name:'Buka menu'});
  await menu.click();
  await page.getByLabel('Tutup menu').waitFor();
  assert(await page.locator('main').evaluate(e => !!e.closest('[inert]')));
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Buka menu');
  await menu.click();
  await page.getByText('Semua Arsip Surat',{exact:true}).click();
  const detail = page.getByRole('button',{name:/Detail surat/}).first();
  await detail.waitFor();
  assert(await page.locator('.archive-table').evaluate(e => e.scrollWidth <= e.clientWidth));
  await detail.click();
  const modal = page.getByRole('dialog',{name:'Detail surat'});
  await modal.waitFor();
  for (const width of [320,390,768,1440]) {
    await size(width);
    assert(await modal.evaluate(e => e.scrollWidth <= e.clientWidth));
  }
  await size(320);
  await page.keyboard.press('Escape');
  await modal.waitFor({state:'hidden'});
  assert(await detail.evaluate(e => e === document.activeElement));
  await menu.click();
  await size(1200);
  assert(await page.locator('main').evaluate(e => !e.closest('[inert]')));
  await size(390);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.context().setOffline(true);
  await page.getByText(/Anda offline/).waitFor();
  await page.reload();
  await page.getByText('Tidak dapat terhubung ke Office Letter System').waitFor();
  await page.context().setOffline(false);
  await page.getByText('Coba lagi').click();
  await menu.waitFor();
  console.log(labels.length + 1, 'pages, navigation, keyboard, letter detail and offline recovery passed');
}

(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({viewport:{width:1440,height:900}});
    page.setDefaultTimeout(12000);
    await check(page);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
