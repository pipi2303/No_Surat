// Only run via the isolated E2E runner.
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { chromium } = require('playwright');
const CFB = require('cfb');
const { QA_EMAIL, QA_MAIN_PASSWORD, QA_PORT, QA_E2E } = process.env;
assert(QA_E2E === 'disposable' && QA_EMAIL && QA_MAIN_PASSWORD && /^\d+$/.test(QA_PORT));
const subject = 'Uji agenda E2E ' + Date.now();
const reason = 'Pembatalan pengujian otomatis';
const pdf = Buffer.from('%PDF-1.4\nstartxref\n0\n%%EOF');

async function workflow(page) {
  const button = name => page.getByRole('button', { name, exact: true });
  const download = async name => {
    const [file] = await Promise.all([page.waitForEvent('download'), button(name).click()]);
    assert.equal(await file.failure(), null);
    return readFile(await file.path());
  };
  const posts = new Map();
  page.on('request', request => {
    if (request.method() !== 'POST') return;
    const path = new URL(request.url()).pathname;
    posts.set(path,(posts.get(path) ?? 0)+1);
  });
  const submit = async (name, endpoint, status) => {
    console.log('Submitting',name);
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === endpoint, {timeout:45000}),
      button(name).evaluate(element=>{ element.click(); element.click(); }),
    ]);
    assert.equal(response.status(), status, endpoint);
    return response.json();
  };
  await page.goto('http://127.0.0.1:' + QA_PORT);
  await page.getByLabel('Email Pengguna').fill(QA_EMAIL);
  await page.locator('#login-password').fill(QA_MAIN_PASSWORD);
  await button('Masuk ke Aplikasi').click();
  await button('Buat / Registrasi Surat').click();
  for (const [label, value] of [
    [/Masukkan perihal/,subject], [/Jabatan \/ Pejabat/,'Kepala divisi'],
    [/Nama pejabat/,'Tim E2E'], [/Kota \/ Instansi/,'Jakarta'], [/Ringkasan isi/,'Pengujian surat keluar'],
  ]) await page.getByPlaceholder(label).fill(value);
  await page.locator('main input[type=file]').setInputFiles({name:'uji.pdf',mimeType:'application/pdf',buffer:pdf});
  const draft = await submit('Simpan sebagai Draft','/api/letters',201);
  assert.equal(draft.status,'DRAFT');
  assert.equal(draft.officialNumber,null);
  const dialog = page.getByRole('dialog',{ name:'Detail surat' });
  await dialog.getByText('uji.pdf',{exact:true}).waitFor();
  assert.deepEqual(await download('Unduh'),pdf);
  const path = '/api/letters/' + draft.id;
  const registered = await submit('Terbitkan Nomor Resmi Sekarang',path+'/register',200);
  assert.equal(registered.status,'REGISTERED');
  assert(registered.officialNumber);
  await dialog.getByRole('heading',{name:registered.officialNumber,exact:true}).waitFor();
  await button('Batalkan Surat').click();
  await dialog.getByPlaceholder(/Masukkan alasan resmi/).fill(reason);
  const cancelled = await submit('Konfirmasi Batalkan Surat',path+'/cancel',200);
  assert.equal(cancelled.status,'CANCELLED');
  assert.equal(cancelled.officialNumber,registered.officialNumber);
  await dialog.getByText(/Alasan Pembatalan:/).waitFor();
  await button('Tutup detail surat').click();
  await button('Laporan Surat').click();
  await page.locator('main tbody').getByText(subject,{exact:true}).waitFor();
  const csv = (await download('Export CSV')).toString();
  const xlsx = CFB.read(await download('Export Excel (.XLSX)'),{type:'buffer'});
  const xml = ['/xl/worksheets/sheet1.xml','/xl/sharedStrings.xml'].map(name =>
    Buffer.from(CFB.find(xlsx,name)?.content ?? []).toString()).join('');
  for (const text of [subject,registered.officialNumber,reason]) {
    assert(csv.includes(text),'CSV missing agenda field');
    assert(xml.includes(text),'XLSX missing agenda field');
  }
  await button('Audit Trail').click();
  await page.getByLabel('Jenis aktivitas').selectOption('CANCEL_LETTER');
  await page.getByRole('button',{name:/Detail audit/}).first().click();
  await page.getByText(/Nilai Sesudah Perubahan/).waitFor();
  await button('Keluar (Logout)').click();
  await page.getByLabel('Email Pengguna').waitFor();
  for (const endpoint of ['/api/letters',path+'/register',path+'/cancel'])
    assert.equal(posts.get(endpoint),1,'Repeated submission '+endpoint);
  console.log('Browser: double-click prevention, draft, file download, registration, cancellation, CSV/XLSX, audit and logout passed');
}

(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({viewport:{width:1440,height:900}});
    page.setDefaultTimeout(25000);
    page.on('response', response => {
      const path = new URL(response.url()).pathname;
      if (path.startsWith('/api/') && response.status() >= 400) {
        console.error('API', response.request().method(), path, response.status());
      }
    });
    const errors = [];
    page.on('pageerror', e => {errors.push(e.name); console.log('Browser error',e.name,e.message.slice(0,140));});
    try { await workflow(page); }
    catch (error) {
      console.error('UI alerts:',await page.getByRole('alert').allTextContents());
      throw error;
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
