import { pool, ensureSchema } from './index.ts';
import { ensureIndexes, ensureInitialAdmin, ensureSeeded } from './repository.ts';
import { migrateTenancy, resolveTenant, withTenant } from './tenancy.ts';
import { provisionWebRole } from './webRole.ts';

async function migrate() {
  if (process.env.NODE_ENV !== 'production') throw Error('Gunakan NODE_ENV=production.');
  const webPassword = process.env.SQL_WEB_PASSWORD ?? '';
  if (!process.env.SQL_HOST || !process.env.SQL_DB_NAME || !process.env.SQL_USER ||
      !process.env.SQL_PASSWORD || webPassword.length < 24 || webPassword === process.env.SQL_PASSWORD)
    throw Error('Periksa kredensial migrasi dan SQL_WEB_PASSWORD terpisah minimal 24 karakter.');
  await ensureSchema(pool);
  await migrateTenancy(pool);
  await ensureIndexes();
  const main = await resolveTenant(pool,'main');
  if(!main)throw Error('Tenant utama belum tersedia.');
  await withTenant(main, async () => {
    await ensureSeeded();
    await ensureInitialAdmin();
    const admins = await pool.query("SELECT 1 FROM users WHERE tenant_id=$1 AND role_code='SUPER_ADMIN' AND is_active AND NOT is_demo LIMIT 1", [main.id]);
    if (!admins.rowCount) throw Error('Admin awal belum tersedia.');
  });
  await provisionWebRole(pool,webPassword);
  console.log('Skema dan izin database No Surat siap.');
}
migrate().catch((error)=>{
  console.error('Migrasi gagal. Periksa konfigurasi, versi PostgreSQL dan izin pemilik database.',error?.code ?? error?.cause?.code ?? error?.name);
  process.exitCode=1;
}).finally(()=>pool.end());
