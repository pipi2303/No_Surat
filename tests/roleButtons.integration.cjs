// Synthetic accounts only. Run after workflow and mobile in the isolated browser suite.
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {chromium} = require('playwright');
const {QA_E2E,QA_EMAIL,QA_MAIN_PASSWORD,QA_PORT} = process.env;
assert(QA_E2E==='disposable' && QA_EMAIL && QA_MAIN_PASSWORD && /^\d+$/.test(QA_PORT));
const origin = 'http://127.0.0.1:'+QA_PORT;
const headers = {'X-Surat-Tenant':'main','Content-Type':'application/json'};
async function api(path, data, status=200) {
  const response = await fetch(origin+'/api/'+path, {
    headers,method:data?'POST':'GET',body:JSON.stringify(data),redirect:'error'
  });
  assert.equal(response.status,status,path);
  return response.json();
}

async function verify(browser,role,account,emptyMaster=false) {
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  const errors = [];
  page.on('pageerror',e=>errors.push(e.name));
  let writes = 0, previews = 0;
  if (emptyMaster) {
    await page.route('**/api/master-bundle',async route=>{
      const response=await route.fetch();
      await route.fulfill({response,json:{...await response.json(),letterTypes:[]}});
    });
  }
  page.on('request',request=>{
    if (new URL(request.url()).pathname==='/api/numbering/preview') previews++;
    if (request.method()==='POST' && new URL(request.url()).pathname==='/api/letters') writes++;
  });
  const nav = name => page.locator('aside').getByRole('button',{name,exact:true});
  const main = page.locator('main');
  const button = name => main.getByRole('button',{name,exact:true});
  const admin = ['SUPER_ADMIN','ADMIN_GA_HRD'].includes(role);
  const create = role!=='AUDITOR';
  const report = role!=='DRAFT_ONLY';
  try {
    await page.goto(origin);
    await page.getByLabel('Email Pengguna').fill(account.email);
    await page.locator('#login-password').fill(account.password);
    await page.getByRole('button',{name:'Masuk ke Aplikasi'}).click();
    await nav('Semua Arsip Surat').waitFor();
    for (const [label,allowed] of [
      ['Buat / Registrasi Surat',create],['Laporan Surat',report],
      ['Audit Trail',admin || role==='AUDITOR'],['Manajemen Pengguna',admin],
      ['Paket & Fitur',role==='SUPER_ADMIN'],['Pengaturan & Uji Sistem',role==='SUPER_ADMIN'],
      ['Kelola Perusahaan',role==='SUPER_ADMIN'],['Dashboard Multi-Tenant',role==='SUPER_ADMIN']
    ]) assert.equal(await nav(label).count(),Number(allowed),role+' '+label);
    if (role==='SUPER_ADMIN') {
      await main.getByRole('heading',{name:'Dashboard Multi-Tenant'}).waitFor();
      await main.getByRole('button',{name:/Total perusahaan/}).click();
      await main.getByRole('heading',{name:'Kelola Perusahaan'}).waitFor();
      assert.equal(await main.getByLabel('Filter perusahaan').inputValue(), 'all');
      await nav('Dashboard Multi-Tenant').click();
      await main.getByRole('button',{name:/Mencapai kuota/}).click();
      assert.equal(await main.getByLabel('Filter perusahaan').inputValue(), 'limit');
      await nav('Dashboard Surat').click();
    }
    await nav('Departemen').click();
    await main.getByRole('columnheader',{name:'Nama Departemen'}).waitFor();
    assert.equal(await button('Tambah Departemen').count(),Number(admin),role+' master');
    if (report) {
      await nav('Laporan Surat').click();
      await main.getByRole('heading',{name:/Laporan & Rekapitulasi/}).waitFor();
      for (const label of ['Export CSV','Export Excel (.XLSX)'])
        assert.equal(await button(label).count(),Number(admin),role+' '+label);
    }
    if (create) {
      await nav('Buat / Registrasi Surat').click();
      const save = button('Simpan sebagai Draft');
      await save.waitFor();
      assert.equal(await button('Terbitkan & Daftarkan Nomor Resmi').count(),Number(role!=='DRAFT_ONLY'),role);
      if (emptyMaster) {
        await main.getByRole('alert').filter({hasText:'Jenis surat aktif tidak tersedia'}).waitFor();
        assert(await save.isDisabled());
        assert(await button('Terbitkan & Daftarkan Nomor Resmi').isDisabled());
        assert.equal(previews,0);
        assert.equal(writes,0);
        console.log('Empty letter type prevents preview, draft and publication');
        return;
      }
      const date = main.getByLabel('Tanggal surat',{exact:true});
      const original = await date.inputValue();
      await date.fill('');
      await save.click();
      await main.getByRole('alert').filter({hasText:'Tanggal surat dan tanggal registrasi'}).waitFor();
      await date.fill(original);
      await main.getByPlaceholder(/Masukkan perihal/).fill('   ab  ');
      await save.click();
      await main.getByRole('alert').filter({hasText:'Perihal surat wajib'}).waitFor();
      await main.getByPlaceholder(/Masukkan perihal/).fill('Pengujian validasi');
      await save.click();
      await main.getByRole('alert').filter({hasText:'Pengirim, Penerima'}).waitFor();
      assert.equal(writes,0);
    }
    await page.setViewportSize({width:360,height:800});
    await page.getByRole('button',{name:'Buka menu'}).click();
    await nav('Semua Arsip Surat').waitFor();
    assert.equal(await nav('Buat / Registrasi Surat').count(),Number(create));
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),role+' overflow');
    assert.deepEqual(errors,[]);
    console.log('Role controls passed',role);
  } finally { await page.close(); }
}

(async()=>{
  const owner = {email:QA_EMAIL,password:QA_MAIN_PASSWORD};
  headers.Authorization='Bearer '+(await api('auth/login',owner)).token;
  const departmentId=(await api('master-bundle')).departments[0].id;
  const custom=await api('custom-roles',{name:'QA Draft',base:'STAFF',grants:['letter:create']},201);
  const browser=await chromium.launch();
  try {
    await verify(browser,'SUPER_ADMIN',owner);
    await verify(browser,'SUPER_ADMIN',owner,true);
    for (const role of ['ADMIN_GA_HRD','STAFF','AUDITOR','DRAFT_ONLY']) {
      const account={email:randomUUID()+'@example.org',password:randomUUID()};
      const roleCode=role==='DRAFT_ONLY'?'STAFF':role;
      await api('users',{...account,name:'QA Role',roleCode,
        departmentId:roleCode==='STAFF'?departmentId:null,
        customRoleId:role==='DRAFT_ONLY'?custom.id:undefined},201);
      await verify(browser,role,account);
    }
  } finally { await browser.close(); }
})().catch(error=>{ console.error(error); process.exitCode=1; });
