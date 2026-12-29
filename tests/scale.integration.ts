import assert from 'node:assert/strict';
import writeExcelFile from 'write-excel-file/node';
import { agendaRows, toCSV, type ReportLetter } from '../src/lib/reportRows.ts';
import { reportSheet } from '../src/lib/excelReport.ts';
import { pool, db } from '../src/db/index.ts';
import { resolveTenant, withTenant } from '../src/db/tenancy.ts';
import { issueSession } from '../src/lib/sessions.ts';

assert.equal(process.env.QA_SCALE,'disposable');
assert.equal(process.env.SQL_HOST,'127.0.0.1');
const accounts = (await pool.query('SELECT id,slug FROM tenants ORDER BY id')).rows;
assert.equal(accounts.length,100);
for (const a of accounts) {
  const tenant = await resolveTenant(pool,a.slug);
  a.token = await withTenant(tenant!, () => db.transaction(async tx => {
    const {rows} = await tx.execute('SELECT uid FROM users');
    assert.equal(rows.length,1);
    return issueSession(String(rows[0].uid),tx,'QA');
  }));
}
await pool.end();
async function wave(path:string,n:number) {
  const times:number[]=[];
  let sample: ReportLetter[] = [];
  await Promise.all(accounts.slice(0,n).map(async a=>{
    const start=performance.now();
    const res=await fetch('http://127.0.0.1:'+process.env.PORT+'/api/'+path,{
      headers:{Authorization:'Bearer '+a.token,'X-Surat-Tenant':a.slug},redirect:'error',signal:AbortSignal.timeout(60000)
    });
    assert.equal(res.status,200,path+' '+res.status);
    const data=await res.json();
    times.push(performance.now()-start);
    const rows=data.recentLetters ?? data.items ?? data.letters;
    assert(rows.every((r:{tenantId:number})=>r.tenantId===a.id));
    if (data.kpis) {
      assert.equal(data.kpis.totalLetters,1000);
      assert.equal(data.kpis.totalRegistered,800);
      assert.equal(data.kpis.totalCancelled,100);
      assert.equal(data.kpis.totalDraft,100);
      assert.equal(rows.length,7);
      assert.equal(data.monthlySeries.reduce((s:number,r:{total:number})=>s+r.total,0),1000);
      assert.equal(data.byDepartment.find((d:{code:string})=>d.code==='HRD').total,1000);
      assert.equal(data.byType.find((t:{code:string})=>t.code==='BA').count,1000);
    } else if (data.letters) {
      assert.equal(rows.length,1000);
      if(a.id===1) sample=rows;
    } else assert.equal(data.total,path.includes('search') ? 11 : 1000);
  }));
  times.sort((a,b)=>a-b);
  console.log(path,n,'p50/p95 ms',Math.round(times[Math.ceil(n*.5)-1]),Math.round(times[Math.ceil(n*.95)-1]));
  return sample;
}
await wave('dashboard?year=2026',5);
await wave('dashboard?year=2026',100);
await wave('letters?search=Agenda%2099',100);
await wave('letters?year=2026',50);
const full=await wave('reports?year=2026',10);
const rows=await wave('reports?year=2026&compact=1',10);
assert('summary' in full[0] && !('summary' in rows[0]));
console.log('JSON bytes full/compact',Buffer.byteLength(JSON.stringify(full)),Buffer.byteLength(JSON.stringify(rows)));
assert.deepEqual(agendaRows(full),agendaRows(rows));
const start=performance.now();
const exportRows=agendaRows(rows);
console.log('CSV bytes',Buffer.byteLength(toCSV(exportRows)),'ms',Math.round(performance.now()-start));
const excelStart=performance.now();
const buffer=await writeExcelFile(reportSheet(exportRows),{sheet:'QA'}).toBuffer();
console.log('Excel ms',Math.round(performance.now()-excelStart),'bytes',buffer.length);
