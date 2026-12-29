import { z } from 'zod';
import { pool } from './index.ts';
import { hashPassword } from './repository.ts';
import { companyInput, createAdmin, onboard } from './onboarding.ts';

async function provision() {
  const [slug, name, code, email] = process.argv.slice(2);
  const company = companyInput.safeParse({ slug, name, code, email });
  const password = z.string().min(12).safeParse(process.env.TENANT_ADMIN_PASSWORD);
  if (!company.success || !password.success)
    throw new Error('Periksa slug, nama, kode, email dan TENANT_ADMIN_PASSWORD (minimal 12 karakter).');
  const passwordHash = hashPassword(password.data);
  await onboard(company.data, 'Enterprise', { uid: 'system', name: 'Sistem' }, (tx) =>
    createAdmin(tx, company.data.email, 'Administrator', passwordHash),
  );
  console.log('Perusahaan berhasil dibuat:', company.data.slug);
}
provision()
  .catch((error) => {
    console.error(
      error.cause?.code === '23505'
        ? 'Kode perusahaan sudah digunakan.'
        : error.cause
          ? 'Inisialisasi gagal. Periksa skema dan akun database.'
          : error.message,
    );
    process.exitCode = 1;
  })
  .finally(() => pool.end());
