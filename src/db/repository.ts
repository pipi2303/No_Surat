import { currentTenant } from './tenancy.ts';
import { TenantWriteQueue, databaseFailure } from './writeQueue.ts';
import { auditJson, auditText, auditDescription, safeAudit } from '../lib/auditPrivacy.ts';
import { PublicError } from '../lib/publicError.ts';
import { checkWrite, PlanError } from './limits.ts';
import { applicableRules, officeDate, officeYear } from '../lib/letterDates.ts';
import crypto from 'crypto';
import { and, asc, count, desc, eq, gte, ilike, inArray, lte, or, sql } from 'drizzle-orm';
import { db, maintenance } from './index.ts';
import {
  auditLogs,
  companySettings,
  departments,
  letterAttachments,
  letterRequests,
  letterClassifications,
  letters,
  letterTypes,
  numberingCounters,
  numberingRules,
  permissions,
  roles,
  userRoles,
  users,
} from './schema.ts';

export const ROMAN_MONTHS = [
  'I', 'II', 'III', 'IV', 'V', 'VI',
  'VII', 'VIII', 'IX', 'X', 'XI', 'XII',
];

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, 100000, 64, 'sha512').toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  if (!stored) return false;
  if (stored.includes(':')) {
    const [salt, hash] = stored.split(':');
    const expected = crypto.pbkdf2Sync(password, salt, 100000, 64, 'sha512').toString('hex');
    const storedHash=Buffer.from(hash??'','hex');
    return storedHash.length===64 && crypto.timingSafeEqual(Buffer.from(expected,'hex'),storedHash);
  }
  // ponytail: legacy static-salt fallback; migrated automatically on next login
  const legacy = crypto.pbkdf2Sync(password, 'olms_enterprise_salt_v1', 1000, 64, 'sha512').toString('hex');
  const legacyHash=Buffer.from(stored,'hex');
  return legacyHash.length===64 && crypto.timingSafeEqual(Buffer.from(legacy,'hex'),legacyHash);
}

export function getRomanMonth(monthNumber1To12: number): string {
  return ROMAN_MONTHS[Math.max(0, Math.min(11, monthNumber1To12 - 1))] || 'I';
}

export function parseLetterDateParts(letterDateStr: string): { year: number; month: number } {
  const parsed = new Date(letterDateStr);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== letterDateStr) {
    throw new Error('Tanggal surat tidak valid.');
  }
  return { year: parsed.getUTCFullYear(), month: parsed.getUTCMonth() + 1 };
}

export function buildScopeKey(
  scopeType: string,
  deptCode: string,
  typeCode: string
): string {
  switch (scopeType) {
    case 'GLOBAL':
      return 'GLOBAL';
    case 'DEPARTMENT':
      return `DEPT:${deptCode}`;
    case 'LETTER_TYPE':
      return `TYPE:${typeCode}`;
    case 'DEPT_AND_TYPE':
    default:
      return `DEPT_TYPE:${deptCode}_${typeCode}`;
  }
}

export function buildPeriodKeys(
  resetPeriod: string,
  year: number,
  month: number
): { periodYear: number; periodMonth: number } {
  if (resetPeriod === 'NEVER') {
    return { periodYear: 0, periodMonth: 0 };
  }
  if (resetPeriod === 'MONTHLY') {
    return { periodYear: year, periodMonth: month };
  }
  // Default: YEARLY
  return { periodYear: year, periodMonth: 0 };
}

export function formatLetterNumber(params: {
  template: string;
  separator: string;
  digitPadding: number;
  sequence: number;
  companyCode: string;
  deptCode: string;
  typeCode: string;
  classCode: string;
  year: number;
  month: number;
}): { formatted: string; components: Record<string, string | number> } {
  const seqStr = String(params.sequence).padStart(params.digitPadding || 3, '0');
  const monthStr = String(params.month).padStart(2, '0');
  const romanMonth = getRomanMonth(params.month);
  const yearStr = String(params.year);

  const normalizedTemplate = params.template.replace(/\//g, params.separator || '/');

  const formatted = normalizedTemplate
    .replace(/\{SEQ\}/g, seqStr)
    .replace(/\{COMP\}/g, params.companyCode)
    .replace(/\{DEPT\}/g, params.deptCode)
    .replace(/\{TYPE\}/g, params.typeCode)
    .replace(/\{CLASS\}/g, params.classCode)
    .replace(/\{ROMAN_MONTH\}/g, romanMonth)
    .replace(/\{MONTH\}/g, monthStr)
    .replace(/\{YEAR\}/g, yearStr);

  return {
    formatted,
    components: {
      sequence: params.sequence,
      sequenceFormatted: seqStr,
      companyCode: params.companyCode,
      departmentCode: params.deptCode,
      letterTypeCode: params.typeCode,
      classificationCode: params.classCode,
      month: monthStr,
      romanMonth,
      year: yearStr,
      separator: params.separator || '/',
      template: params.template,
      dateSource: 'LETTER_DATE',
    },
  };
}

export async function ensureSeeded(company?: { name: string; code: string; email: string },
  writer: Pick<typeof db, 'select' | 'insert'> = db) {
  try {
    const existingSettings = await writer.select().from(companySettings);
    if (existingSettings.length > 0) {
      return;
    }

    // 1. Seed Company Settings
    await writer.insert(companySettings).values(company ? {
      companyName: company.name, companyCode: company.code, email: company.email,
      address: '', phone: '', website: '',
    } : {
      companyName: 'PT Nusantara Teknologi Mandiri',
      companyCode: 'NTM',
      logoUrl: '',
      address: 'Gedung Menara Korporat Lt. 18, Jl. Jend. Sudirman Kav. 52-53, Jakarta Selatan 12190',
      phone: '(021) 5150-8899',
      email: 'sekretariat@nusantaratek.co.id',
      website: 'https://www.nusantaratek.co.id',
      npwpOrRegNumber: '01.345.678.9-012.000',
    });

    // 2. Seed Roles
    const insertedRoles = company ? [] : await maintenance
      .insert(roles)
      .values([
        {
          code: 'SUPER_ADMIN',
          name: 'Super Admin',
          description: 'Akses penuh ke seluruh konfigurasi sistem, pengguna, aturan penomoran, master data, surat, dan audit trail.',
        },
        {
          code: 'ADMIN_GA_HRD',
          name: 'Admin HRD / GA / Sekretariat',
          description: 'Mengelola registrasi surat, pembatalan surat, master data operasional, dan laporan administrasi.',
        },
        {
          code: 'STAFF',
          name: 'Staff Departemen',
          description: 'Membuat draft surat, menerbitkan nomor surat sesuai departemen, dan mengunggah lampiran dokumen.',
        },
        {
          code: 'AUDITOR',
          name: 'Viewer / Auditor',
          description: 'Baca arsip publik dan internal, laporan dan ringkasan audit.',
        },
      ])
      .onConflictDoNothing()
      .returning();

    // 3. Seed Permissions
    if (!company) await maintenance
      .insert(permissions)
      .values([
        {
          code: 'letter:view',
          name: 'Lihat Daftar & Detail Surat',
          module: 'Manajemen Surat',
          roleCodes: JSON.stringify(['SUPER_ADMIN', 'ADMIN_GA_HRD', 'STAFF', 'AUDITOR']),
        },
        {
          code: 'letter:create',
          name: 'Buat Draft & Registrasi Surat',
          module: 'Manajemen Surat',
          roleCodes: JSON.stringify(['SUPER_ADMIN', 'ADMIN_GA_HRD', 'STAFF']),
        },
        {
          code: 'letter:cancel',
          name: 'Batalkan Surat Terdaftar',
          module: 'Manajemen Surat',
          roleCodes: JSON.stringify(['SUPER_ADMIN', 'ADMIN_GA_HRD']),
        },
        {
          code: 'master:manage',
          name: 'Kelola Master Data & Aturan Penomoran',
          module: 'Master Data',
          roleCodes: JSON.stringify(['SUPER_ADMIN', 'ADMIN_GA_HRD']),
        },
        {
          code: 'audit:view',
          name: 'Lihat Jejak Audit (Audit Trail)',
          module: 'Audit Trail',
          roleCodes: JSON.stringify(['SUPER_ADMIN', 'ADMIN_GA_HRD', 'AUDITOR']),
        },
        {
          code: 'user:manage',
          name: 'Kelola Pengguna & Konfigurasi Sistem',
          module: 'Manajemen Pengguna',
          roleCodes: JSON.stringify(['SUPER_ADMIN']),
        },
      ])
      .onConflictDoNothing();

    // 4. Seed Departments
    const insertedDepts = await writer
      .insert(departments)
      .values([
        {
          code: 'HRD',
          name: 'Human Resources Development',
          description: 'Pengelolaan SDM, kepegawaian, rekrutmen, dan surat keputusan karyawan.',
          isActive: true,
        },
        {
          code: 'GA',
          name: 'General Affairs & Sekretariat',
          description: 'Pengelolaan fasilitas kantor, kesekretariatan, surat masuk eksternal, dan operasional umum.',
          isActive: true,
        },
        {
          code: 'FIN',
          name: 'Finance & Accounting',
          description: 'Pengelolaan keuangan, perpajakan, penagihan, dan administrasi perbankan.',
          isActive: true,
        },
        {
          code: 'IT',
          name: 'Information Technology',
          description: 'Pengelolaan infrastruktur teknologi informasi, sistem aplikasi, dan keamanan siber.',
          isActive: true,
        },
        {
          code: 'LEGAL',
          name: 'Legal & Corporate Compliance',
          description: 'Pengelolaan dokumen hukum, perjanjian kerja sama, perizinan, dan kepatuhan regulasi.',
          isActive: true,
        },
        {
          code: 'OPS',
          name: 'Operations & Project Management',
          description: 'Pelaksanaan operasional harian, pengiriman proyek, dan koordinasi teknis lapangan.',
          isActive: true,
        },
      ])
      .onConflictDoNothing()
      .returning();

    const deptMap = Object.fromEntries(insertedDepts.map((d) => [d.code, d.id]));

    // 5. Seed Letter Types
    const insertedTypes = await writer
      .insert(letterTypes)
      .values([
        {
          code: 'SK',
          name: 'Surat Keputusan',
          allowedCategories: 'OUTGOING,INTERNAL',
          description: 'Penetapan kebijakan resmi, pengangkatan, atau mutasi jabatan.',
          isActive: true,
        },
        {
          code: 'ST',
          name: 'Surat Tugas',
          allowedCategories: 'OUTGOING,INTERNAL',
          description: 'Penugasan resmi karyawan untuk perjalanan dinas atau pekerjaan khusus.',
          isActive: true,
        },
        {
          code: 'UND',
          name: 'Surat Undangan',
          allowedCategories: 'OUTGOING,INCOMING,INTERNAL',
          description: 'Undangan rapat, sosialisasi, atau kegiatan resmi perusahaan.',
          isActive: true,
        },
        {
          code: 'SP',
          name: 'Surat Peringatan',
          allowedCategories: 'INTERNAL',
          description: 'Pembinaan kedisiplinan karyawan sesuai peraturan perusahaan.',
          isActive: true,
        },
        {
          code: 'SKET',
          name: 'Surat Keterangan',
          allowedCategories: 'OUTGOING,INTERNAL',
          description: 'Keterangan kerja, pengalaman, domisili perusahaan, atau referensi.',
          isActive: true,
        },
        {
          code: 'SPH',
          name: 'Surat Permohonan / Penawaran',
          allowedCategories: 'OUTGOING,INCOMING',
          description: 'Permohonan kerja sama, penawaran harga, atau permintaan informasi resmi.',
          isActive: true,
        },
        {
          code: 'SE',
          name: 'Surat Edaran',
          allowedCategories: 'OUTGOING,INTERNAL',
          description: 'Pemberitahuan kebijakan atau pengumuman resmi ke seluruh unit kerja.',
          isActive: true,
        },
        {
          code: 'MEMO',
          name: 'Memorandum Internal',
          allowedCategories: 'INTERNAL',
          description: 'Komunikasi koordinasi resmi antardepartemen di dalam perusahaan.',
          isActive: true,
        },
        {
          code: 'BA',
          name: 'Berita Acara',
          allowedCategories: 'OUTGOING,INCOMING,INTERNAL',
          description: 'Dokumentasi serah terima barang/pekerjaan atau kesepakatan resmi.',
          isActive: true,
        },
        {
          code: 'SM',
          name: 'Registrasi Surat Masuk Umum',
          allowedCategories: 'INCOMING',
          description: 'Pencatatan surat masuk resmi dari instansi, klien, atau mitra eksternal.',
          isActive: true,
        },
      ])
      .onConflictDoNothing()
      .returning();

    const typeMap = Object.fromEntries(insertedTypes.map((t) => [t.code, t.id]));

    // 6. Seed Letter Classifications
    const insertedClass = await writer
      .insert(letterClassifications)
      .values([
        {
          code: 'BIASA',
          name: 'Biasa / Umum',
          confidentialityLevel: 'PUBLIC',
          description: 'Dokumen korespondensi reguler yang dapat diakses oleh unit kerja terkait.',
          isActive: true,
        },
        {
          code: 'INTERNAL',
          name: 'Internal Terbatas',
          confidentialityLevel: 'INTERNAL',
          description: 'Hanya untuk kalangan internal perusahaan, tidak untuk dipublikasikan.',
          isActive: true,
        },
        {
          code: 'RAHASIA',
          name: 'Rahasia (Confidential)',
          confidentialityLevel: 'CONFIDENTIAL',
          description: 'Dokumen sensitif SDM, keuangan, atau hukum yang hanya boleh diakses pihak berwenang.',
          isActive: true,
        },
        {
          code: 'SANGAT_RAHASIA',
          name: 'Sangat Rahasia (Strictly Confidential)',
          confidentialityLevel: 'STRICTLY_CONFIDENTIAL',
          description: 'Dokumen strategis direksi atau keputusan krusial dengan pembatasan ketat.',
          isActive: true,
        },
      ])
      .onConflictDoNothing()
      .returning();

    const classMap = Object.fromEntries(insertedClass.map((c) => [c.code, c.id]));

    const seedYear = officeYear();
    // 7. Seed Numbering Rules
    const insertedRules = await writer
      .insert(numberingRules)
      .values([
        {
          name: 'Standar Surat Keluar Korporat',
          category: 'OUTGOING',
          formatTemplate: '{SEQ}/{DEPT}/{TYPE}/{ROMAN_MONTH}/{YEAR}',
          scopeType: 'DEPT_AND_TYPE',
          resetPeriod: 'YEARLY',
          digitPadding: 3,
          separator: '/',
          dateSource: 'LETTER_DATE',
          isActive: true,
          effectiveDate: `${seedYear}-01-01`,
        },
        {
          name: 'Standar Surat Internal & Memorandum',
          category: 'INTERNAL',
          formatTemplate: 'INT/{SEQ}/{DEPT}/{TYPE}/{ROMAN_MONTH}/{YEAR}',
          scopeType: 'DEPARTMENT',
          resetPeriod: 'YEARLY',
          digitPadding: 3,
          separator: '/',
          dateSource: 'LETTER_DATE',
          isActive: true,
          effectiveDate: `${seedYear}-01-01`,
        },
        {
          name: 'Standar Registrasi Internal Surat Masuk',
          category: 'INCOMING',
          formatTemplate: 'IN/{SEQ}/{DEPT}/{ROMAN_MONTH}/{YEAR}',
          scopeType: 'GLOBAL',
          resetPeriod: 'MONTHLY',
          digitPadding: 3,
          separator: '/',
          dateSource: 'LETTER_DATE',
          isActive: true,
          effectiveDate: `${seedYear}-01-01`,
        },
      ])
      .returning();

    const ruleMap = Object.fromEntries(insertedRules.map((r) => [r.category, r.id]));

    // 8. Seed Demo Users (non-production only)
    if (company || process.env.NODE_ENV === 'production') {
      return;
    }
    const defaultPwdHash = hashPassword('Demo123!');
    const demoUsers = await db
      .insert(users)
      .values([
        {
          uid: 'demo-super-admin',
          name: 'Budi Santoso (Super Admin)',
          email: 'superadmin@nusantaratek.co.id',
          passwordHash: defaultPwdHash,
          roleCode: 'SUPER_ADMIN',
          departmentId: deptMap['GA'],
          isActive: true,
          isDemo: true,
        },
        {
          uid: 'demo-admin-hrd',
          name: 'Ratna Dewi (Admin HRD & GA)',
          email: 'admin.hrd@nusantaratek.co.id',
          passwordHash: defaultPwdHash,
          roleCode: 'ADMIN_GA_HRD',
          departmentId: deptMap['HRD'],
          isActive: true,
          isDemo: true,
        },
        {
          uid: 'demo-staff-fin',
          name: 'Andi Pratama (Staff Finance)',
          email: 'staff.finance@nusantaratek.co.id',
          passwordHash: defaultPwdHash,
          roleCode: 'STAFF',
          departmentId: deptMap['FIN'],
          isActive: true,
          isDemo: true,
        },
        {
          uid: 'demo-auditor',
          name: 'Hendra Wijaya (Internal Auditor)',
          email: 'auditor@nusantaratek.co.id',
          passwordHash: defaultPwdHash,
          roleCode: 'AUDITOR',
          departmentId: deptMap['LEGAL'],
          isActive: true,
          isDemo: true,
        },
      ])
      .onConflictDoNothing()
      .returning();

    const roleMap = Object.fromEntries(insertedRoles.map((r) => [r.code, r.id]));
    for (const u of demoUsers) {
      if (roleMap[u.roleCode]) {
        await db.insert(userRoles).values({
          userId: u.id,
          roleId: roleMap[u.roleCode],
        });
      }
    }

    // 9. Seed Realistic Letters using the transactional numbering engine
    const sampleLetters = [
      {
        category: 'OUTGOING',
        status: 'REGISTERED',
        letterTypeId: typeMap['SK'],
        departmentId: deptMap['HRD'],
        classificationId: classMap['RAHASIA'],
        letterDate: `${seedYear}-10-02`,
        registrationDate: `${seedYear}-10-02`,
        subject: `Pengangkatan Karyawan Tetap Divisi Engineering Semester II ${seedYear}`,
        sender: 'Direktur SDM & Umum',
        recipient: 'Sdr. Dimas Aditya Pratama',
        destination: 'Internal - Divisi Information Technology',
        summary: 'Penetapan status karyawan tetap setelah evaluasi masa percobaan 6 bulan dengan predikat sangat baik.',
        adminNotes: 'Salinan asli diserahkan ke karyawan dan arsip personal file HRD.',
        createdByUid: 'demo-admin-hrd',
        createdByName: 'Ratna Dewi (Admin HRD & GA)',
      },
      {
        category: 'OUTGOING',
        status: 'REGISTERED',
        letterTypeId: typeMap['UND'],
        departmentId: deptMap['GA'],
        classificationId: classMap['BIASA'],
        letterDate: `${seedYear}-10-05`,
        registrationDate: `${seedYear}-10-05`,
        subject: `Undangan Rapat Koordinasi Vendor Pengadaan Fasilitas Gedung ${seedYear + 1}`,
        sender: 'Kepala Divisi General Affairs',
        recipient: 'Direktur PT Graha Sarana Perkasa',
        destination: 'Jakarta Pusat',
        summary: 'Undangan menghadiri pemaparan teknis pemeliharaan gedung dan pembaruan kontrak tahunan.',
        adminNotes: 'Dikirim melalui kurir resmi dan email sekretariat.',
        createdByUid: 'demo-super-admin',
        createdByName: 'Budi Santoso (Super Admin)',
      },
      {
        category: 'INTERNAL',
        status: 'REGISTERED',
        letterTypeId: typeMap['MEMO'],
        departmentId: deptMap['FIN'],
        classificationId: classMap['INTERNAL'],
        letterDate: `${seedYear}-10-08`,
        registrationDate: `${seedYear}-10-08`,
        subject: 'Batas Akhir Pengajuan Klaim Operasional dan Tutup Buku Kuartal IV',
        sender: 'Kepala Departemen Finance & Accounting',
        recipient: 'Seluruh Kepala Departemen',
        destination: 'Seluruh Unit Kerja Kantor Pusat',
        summary: 'Penyampaian jadwal penutupan pengajuan reimbursement dan verifikasi faktur pajak sebelum tanggal 25 setiap bulan.',
        adminNotes: 'Distribusi ke seluruh departemen.',
        createdByUid: 'demo-staff-fin',
        createdByName: 'Andi Pratama (Staff Finance)',
      },
      {
        category: 'INCOMING',
        status: 'REGISTERED',
        externalOriginalNumber: `412/DIR-MSP/IX/${seedYear}`,
        letterTypeId: typeMap['SPH'],
        departmentId: deptMap['IT'],
        classificationId: classMap['BIASA'],
        letterDate: `${seedYear}-09-24`,
        registrationDate: `${seedYear}-09-25`,
        subject: 'Penawaran Pembaruan Lisensi Cloud Infrastructure & Security Enterprise',
        sender: 'PT Mitra Solusi Prima',
        recipient: 'Kepala Departemen IT PT Nusantara Teknologi Mandiri',
        destination: 'Departemen IT',
        summary: `Surat penawaran perpanjangan lisensi server dan layanan pemantauan keamanan tahun anggaran ${seedYear}/${seedYear + 1}.`,
        adminNotes: 'Diterima oleh resepsionis GA dan diteruskan ke Departemen IT.',
        createdByUid: 'demo-admin-hrd',
        createdByName: 'Ratna Dewi (Admin HRD & GA)',
      },
      {
        category: 'INCOMING',
        status: 'REGISTERED',
        externalOriginalNumber: `B-889/KPP.0402/${seedYear}`,
        letterTypeId: typeMap['SM'],
        departmentId: deptMap['FIN'],
        classificationId: classMap['RAHASIA'],
        letterDate: `${seedYear}-10-12`,
        registrationDate: `${seedYear}-10-13`,
        subject: 'Pemberitahuan Sosialisasi Regulasi Perpajakan Korporasi Elektronik',
        sender: 'Kantor Pelayanan Pajak Madya Jakarta Selatan',
        recipient: 'Direktur Keuangan PT Nusantara Teknologi Mandiri',
        destination: 'Departemen Finance & Accounting',
        summary: 'Undangan dan panduan pembaruan sistem pelaporan e-Faktur korporasi.',
        adminNotes: 'Dokumen fisik tersimpan pada lemari arsip pajak B-02.',
        createdByUid: 'demo-staff-fin',
        createdByName: 'Andi Pratama (Staff Finance)',
      },
      {
        category: 'INTERNAL',
        status: 'REGISTERED',
        letterTypeId: typeMap['SP'],
        departmentId: deptMap['HRD'],
        classificationId: classMap['SANGAT_RAHASIA'],
        letterDate: `${seedYear}-10-15`,
        registrationDate: `${seedYear}-10-15`,
        subject: 'Surat Peringatan Pertama (SP-1) Ketidakdisiplinan Jam Kerja',
        sender: 'Manager HRD',
        recipient: 'Sdr. Riko Kurniawan',
        destination: 'Divisi Operations',
        summary: 'Pemberian peringatan tertulis tahap pertama atas keterlambatan hadir tanpa keterangan.',
        adminNotes: 'Arsip tertutup HRD.',
        createdByUid: 'demo-admin-hrd',
        createdByName: 'Ratna Dewi (Admin HRD & GA)',
      },
      {
        category: 'OUTGOING',
        status: 'REGISTERED',
        letterTypeId: typeMap['BA'],
        departmentId: deptMap['OPS'],
        classificationId: classMap['BIASA'],
        letterDate: `${seedYear}-08-19`,
        registrationDate: `${seedYear}-08-19`,
        subject: 'Berita Acara Serah Terima Implementasi Jaringan Cabang Surabaya',
        sender: 'Kepala Departemen Operations',
        recipient: 'PT Telkom Akses Regional V',
        destination: 'Surabaya, Jawa Timur',
        summary: 'Penyelesaian instalasi dan uji fungsi perangkat jaringan kantor cabang Surabaya.',
        adminNotes: 'Lampiran ditandatangani kedua belah pihak.',
        createdByUid: 'demo-super-admin',
        createdByName: 'Budi Santoso (Super Admin)',
      },
      {
        category: 'OUTGOING',
        status: 'CANCELLED',
        letterTypeId: typeMap['ST'],
        departmentId: deptMap['LEGAL'],
        classificationId: classMap['INTERNAL'],
        letterDate: `${seedYear}-10-18`,
        registrationDate: `${seedYear}-10-18`,
        subject: 'Surat Tugas Verifikasi Dokumen Perizinan Cabang Bandung',
        sender: 'Corporate Legal Head',
        recipient: 'Tim Legal Officer',
        destination: 'Bandung, Jawa Barat',
        summary: 'Penugasan verifikasi lapangan dokumen OSS dan izin operasional.',
        adminNotes: 'Jadwal kunjungan resmi diundur oleh instansi terkait.',
        cancellationReason: 'Perjalanan dinas dibatalkan karena penjadwalan ulang dari pihak instansi pemerintah daerah ke bulan depan.',
        createdByUid: 'demo-super-admin',
        createdByName: 'Budi Santoso (Super Admin)',
      },
      {
        category: 'OUTGOING',
        status: 'DRAFT',
        letterTypeId: typeMap['SKET'],
        departmentId: deptMap['HRD'],
        classificationId: classMap['BIASA'],
        letterDate: `${seedYear}-10-21`,
        registrationDate: `${seedYear}-10-21`,
        subject: 'Surat Keterangan Kerja Aktif a.n. Nadia Putri Maharani',
        sender: 'Manager HRD',
        recipient: 'Bank Mandiri KCP Sudirman',
        destination: 'Jakarta Selatan',
        summary: 'Surat keterangan karyawan aktif untuk keperluan administrasi pengajuan KPR perbankan.',
        adminNotes: 'Menunggu kelengkapan lampiran slip gaji dari karyawan sebelum diterbitkan nomor.',
        createdByUid: 'demo-admin-hrd',
        createdByName: 'Ratna Dewi (Admin HRD & GA)',
      },
    ];

    for (const item of sampleLetters) {
      const created = await createOrRegisterLetter({
        category: item.category as 'OUTGOING' | 'INCOMING' | 'INTERNAL',
        mode: item.status === 'DRAFT' ? 'DRAFT' : 'REGISTER',
        externalOriginalNumber: item.externalOriginalNumber || '',
        letterTypeId: item.letterTypeId,
        departmentId: item.departmentId,
        classificationId: item.classificationId,
        letterDate: item.letterDate,
        registrationDate: item.registrationDate,
        subject: item.subject,
        sender: item.sender,
        recipient: item.recipient,
        destination: item.destination,
        summary: item.summary,
        adminNotes: item.adminNotes,
        numberingRuleId: ruleMap[item.category],
        userUid: item.createdByUid,
        userName: item.createdByName,
        userRole: 'SUPER_ADMIN',
      });

      if (item.status === 'CANCELLED' && item.cancellationReason) {
        await cancelLetter({
          letterId: created.id,
          reason: item.cancellationReason,
          userUid: item.createdByUid,
          userName: item.createdByName,
          userRole: 'SUPER_ADMIN',
        });
      }
    }

  } catch (error) {
    console.error('Failed to seed initial data:', process.env.NODE_ENV === 'production' ? undefined : error);
    throw new Error('Failed to initialize database seed data.', { cause: error });
  }
}

export async function recordAuditLog(params: {
  userUid: string;
  userName: string;
  userRole: string;
  action: string;
  entityType: string;
  entityId: string;
  description: string;
  beforeValue?: unknown;
  afterValue?: unknown;
  reason?: string;
  metadata?: unknown;
}, writer: Pick<typeof db, 'insert'> = db) {
  await writer.insert(auditLogs).values({
    userUid: params.userUid,
    userName: params.userName,
    userRole: params.userRole,
    action: params.action,
    entityType: params.entityType,
    entityId: params.entityId,
    description: auditDescription(params.entityType, params.description),
    beforeValueJson: auditJson(params.entityType, params.beforeValue),
    afterValueJson: auditJson(params.entityType, params.afterValue),
    reason: params.reason ? auditText(params.reason) : null,
    metadataJson: auditJson('META', params.metadata),
  });
}

// Verified Google accounts must already be members of this company.
export async function googleMember(uid: string, email: string) {
  const [member] = await db.select().from(users)
    .where(eq(users.email, email.trim().toLowerCase()));
  if (!member || member.isDemo || !member.isActive) return;
  if (member.uid === uid || member.uid.startsWith('user-') || member.uid.startsWith('admin-init-')) return member;
}

export async function getUserByUid(uid: string) {
  try {
    const rows = await db.select().from(users).where(eq(users.uid, uid));
    return rows[0] || null;
  } catch (error) {
    console.error('Database query failed in getUserByUid:', databaseFailure(error) ?? 'query_error');
    throw new Error('Gagal mengambil data pengguna.', { cause: error });
  }
}

export async function authenticateWithCredentials(email: string, passwordPlain: string, tx: Pick<typeof db, 'select' | 'update'>) {
  try {
    const rows = await tx.select().from(users).where(eq(users.email, email.trim().toLowerCase())).for('update');
    const user = rows[0];
    if (!user || !user.isActive || (process.env.NODE_ENV === 'production' &&
        (user.isDemo || (user.uid.startsWith('admin-init-') && passwordPlain === 'Admin123!')))) {
      return null;
    }
    if (!verifyPassword(passwordPlain, user.passwordHash)) {
      return null;
    }
    // Migrate legacy static-salt hash to per-user random salt on successful login
    if (user.passwordHash && !user.passwordHash.includes(':')) {
      await tx.update(users).set({passwordHash: hashPassword(passwordPlain), updatedAt: new Date()}).where(eq(users.id, user.id));
    }
    return user;
  } catch (error) {
    console.error('Database query failed in authenticateWithCredentials:', process.env.NODE_ENV === 'production' ? undefined : error);
    throw new Error('Gagal melakukan autentikasi kredensial.', { cause: error });
  }
}

type Rule = typeof numberingRules.$inferSelect;
type RuleInput = Pick<Rule, 'formatTemplate' | 'scopeType' | 'resetPeriod' | 'separator' | 'isActive'>;

export function validateRule(input: RuleInput, others: Pick<Rule, 'isActive' | 'formatTemplate' | 'separator' | 'name'>[] = []) {
  if (!input.isActive) return;
  const template = input.formatTemplate.replaceAll('/', input.separator);
  const required = ['{SEQ}'];
  if (['DEPARTMENT', 'DEPT_AND_TYPE'].includes(input.scopeType)) required.push('{DEPT}');
  if (['LETTER_TYPE', 'DEPT_AND_TYPE'].includes(input.scopeType)) required.push('{TYPE}');
  if (input.resetPeriod !== 'NEVER') required.push('{YEAR}');
  for (const token of required) {
    if (!template.includes(token)) throw new PublicError('Format nomor wajib memuat ' + token);
  }
  if (input.resetPeriod === 'MONTHLY' && !/\{(ROMAN_MONTH|MONTH)\}/.test(template)) {
    throw new PublicError('Reset bulanan membutuhkan {MONTH} atau {ROMAN_MONTH}.');
  }
  const conflict = others.find(r => r.isActive && r.formatTemplate.replaceAll('/', r.separator) === template);
  if (conflict) throw new PublicError('Format nomor sama dengan aturan aktif: ' + conflict.name);
}

type Reader = Pick<typeof db, 'select'>;
async function selectRule(reader: Reader, category: string, date: string, id?: number | null, preferred?: number | null) {
  const rules = await reader.select().from(numberingRules)
    .where(and(eq(numberingRules.isActive, true), inArray(numberingRules.category, [category, 'ALL'])))
    .orderBy(numberingRules.id);
  const matches = applicableRules(rules, category, date);
  const rule = id != null ? matches.find(r => r.id === id) : matches.find(r => r.id === preferred) ?? matches[0];
  if (!rule) throw new PublicError('Aturan penomoran tidak berlaku pada tanggal atau kategori surat ini.');
  validateRule(rule);
  return rule;
}

export function validatePublication(data: {
  category: string; externalOriginalNumber?: string | null; subject: string; summary: string;
  sender: string; recipient: string; destination: string; letterDate: string; registrationDate: string;
}) {
  if (data.category === 'INCOMING' && (data.externalOriginalNumber?.trim().length ?? 0) < 2) {
    throw new PublicError('Lengkapi nomor asli pengirim melalui Edit Informasi sebelum menerbitkan surat masuk.');
  }
  if ([data.subject, data.summary].some(v => v.trim().length < 5) ||
      [data.sender, data.recipient, data.destination].some(v => v.trim().length < 2)) {
    throw new PublicError('Lengkapi informasi surat sebelum penerbitan.');
  }
  for (const value of [data.letterDate, data.registrationDate]) {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
      throw new PublicError('Tanggal surat atau registrasi tidak valid.');
    }
  }
}

async function checkNumber(reader: Reader, value: string) {
  const [used] = await reader.select({ id: letters.id }).from(letters).where(eq(letters.officialNumber, value));
  if (used) throw new PublicError('Nomor sudah digunakan. Periksa konflik format pada Aturan Penomoran.');
}

export async function previewLetterNumber(params: {
  category: string;
  departmentId: number;
  letterTypeId: number;
  classificationId: number;
  letterDate: string;
  numberingRuleId?: number;
}, role: string) {
  try {
    const { dept, lType, lClass } = await db.transaction(tx => activeReferences(tx, params, role));
    const [comp] = await db.select().from(companySettings);

    const rule = await selectRule(db, params.category, params.letterDate, params.numberingRuleId);
    const { year, month } = parseLetterDateParts(params.letterDate);
    const scopeKey = buildScopeKey(rule.scopeType, dept.code, lType.code);
    const { periodYear, periodMonth } = buildPeriodKeys(rule.resetPeriod, year, month);
    const counterKey = `${rule.id}:${scopeKey}:${periodYear}:${periodMonth}`;

    const existingCounters = await db
      .select()
      .from(numberingCounters)
      .where(eq(numberingCounters.counterKey, counterKey));

    const nextSeq = (existingCounters[0]?.lastSequence || 0) + 1;

    const { formatted, components } = formatLetterNumber({
      template: rule.formatTemplate,
      separator: rule.separator,
      digitPadding: rule.digitPadding,
      sequence: nextSeq,
      companyCode: comp?.companyCode || 'NTM',
      deptCode: dept.code,
      typeCode: lType.code,
      classCode: lClass?.code || 'BIASA',
      year,
      month,
    });

    await checkNumber(db, formatted);
    return {
      isPreview: true,
      previewNumber: formatted,
      nextSequence: nextSeq,
      ruleId: rule.id,
      ruleName: rule.name,
      scopeType: rule.scopeType,
      resetPeriod: rule.resetPeriod,
      dateSource: 'LETTER_DATE',
      components,
    };
  } catch (error) {
    if (error instanceof PublicError) throw error;
    console.error('Failed to preview letter number:', process.env.NODE_ENV === 'production' ? undefined : error);
    throw new Error(
      error instanceof Error ? error.message : 'Gagal membuat pratinjau nomor surat.',
      { cause: error }
    );
  }
}

export const visibleLevels = ['PUBLIC', 'INTERNAL'];

export function visibleClassificationFilter() {
  return inArray(letters.classificationId, db.select({ id: letterClassifications.id })
    .from(letterClassifications).where(inArray(letterClassifications.confidentialityLevel, visibleLevels)));
}

export class DuplicateRequestError extends PublicError {}

// Keep master data stable until the registration and audit event commit.
async function activeReferences(tx: Reader, data: {
  category: string; departmentId: number; letterTypeId: number; classificationId: number;
}, role: string) {
  const [dept] = await tx.select().from(departments)
    .where(eq(departments.id, data.departmentId)).for('share');
  const [lType] = await tx.select().from(letterTypes)
    .where(eq(letterTypes.id, data.letterTypeId)).for('share');
  const [lClass] = await tx.select().from(letterClassifications)
    .where(eq(letterClassifications.id, data.classificationId)).for('share');
  if (!dept?.isActive || !lType?.isActive || !lClass?.isActive)
    throw new PublicError('Departemen, jenis surat, atau klasifikasi tidak ditemukan atau sudah nonaktif.');
  if (!lType.allowedCategories.split(',').includes(data.category))
    throw new PublicError('Jenis surat tidak sesuai dengan kategori surat.');
  if (role === 'STAFF' && !visibleLevels.includes(lClass.confidentialityLevel))
    throw new PublicError('Klasifikasi surat tidak dapat diakses.');
  return { dept, lType, lClass };
}

const letterWrites = new TenantWriteQueue();

export async function createOrRegisterLetter(params: {
  requestKey?: string;
  category: 'OUTGOING' | 'INCOMING' | 'INTERNAL';
  mode: 'DRAFT' | 'REGISTER';
  externalOriginalNumber?: string;
  letterTypeId: number;
  departmentId: number;
  classificationId: number;
  letterDate: string;
  registrationDate: string;
  subject: string;
  sender: string;
  recipient: string;
  destination: string;
  summary: string;
  adminNotes?: string;
  numberingRuleId?: number;
  userUid: string;
  userName: string;
  userRole: string;
}) {
  try {
    return await letterWrites.run(currentTenant().id, () => db.transaction(async (tx) => {
      const { requestKey, userUid, userName, userRole, ...payload } = params;
      const requestId = requestKey && JSON.stringify([userUid, requestKey]);
      const fingerprint = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
      if (requestId) {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${requestId}, 0))`);
        const [prior] = await tx.select().from(letterRequests).where(eq(letterRequests.requestId, requestId));
        if (prior) {
          if (prior.fingerprint !== fingerprint) {
            throw new DuplicateRequestError('Permintaan ini sudah tersimpan dengan isian berbeda. Periksa arsip surat.');
          }
          const [saved] = await tx.select().from(letters).where(and(eq(letters.id, prior.letterId),
            userRole === 'STAFF' ? and(eq(letters.departmentId, params.departmentId), visibleClassificationFilter()) : undefined));
          if (!saved) throw new DuplicateRequestError('Surat tidak dapat diakses lagi.');
          return saved;
        }
      }
      await checkWrite(tx, params.category, params.mode === 'REGISTER' ? 'registrations' : undefined);
      const { dept, lType, lClass } = await activeReferences(tx, params, params.userRole);
      const [comp] = await tx.select().from(companySettings);

      const { year, month } = parseLetterDateParts(params.letterDate);
      const randomSuffix = crypto.randomBytes(9).toString('base64url');
      const letterCode = `REG-${year}${String(month).padStart(2, '0')}-${randomSuffix}`;

      let officialNumber: string | null = null;
      let allocatedSeq: number | null = null;
      let selectedRuleId: number | null = params.numberingRuleId || null;
      let componentsJson: string | null = null;

      if (params.mode === 'REGISTER') {
        validatePublication(params);
        const rule = await selectRule(tx, params.category, params.letterDate, params.numberingRuleId);
        selectedRuleId = rule.id;
        const scopeKey = buildScopeKey(rule.scopeType, dept.code, lType.code);
        const { periodYear, periodMonth } = buildPeriodKeys(rule.resetPeriod, year, month);
        const counterKey = `${rule.id}:${scopeKey}:${periodYear}:${periodMonth}`;

        // Atomic concurrency-safe increment via PostgreSQL INSERT ... ON CONFLICT DO UPDATE
        const updatedCounters = await tx
          .insert(numberingCounters)
          .values({
            counterKey,
            ruleId: rule.id,
            scopeKey,
            periodYear,
            periodMonth,
            lastSequence: 1,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: [numberingCounters.tenantId, numberingCounters.counterKey],
            set: {
              lastSequence: sql`${numberingCounters.lastSequence} + 1`,
              updatedAt: new Date(),
            },
          })
          .returning();

        allocatedSeq = updatedCounters[0].lastSequence;

        const formattedResult = formatLetterNumber({
          template: rule.formatTemplate,
          separator: rule.separator,
          digitPadding: rule.digitPadding,
          sequence: allocatedSeq,
          companyCode: comp?.companyCode || 'NTM',
          deptCode: dept.code,
          typeCode: lType.code,
          classCode: lClass.code,
          year,
          month,
        });

        officialNumber = formattedResult.formatted;
        await checkNumber(tx, officialNumber);
        componentsJson = JSON.stringify({
          ...formattedResult.components,
          ruleId: rule.id,
          ruleName: rule.name,
          scopeType: rule.scopeType,
          resetPeriod: rule.resetPeriod,
          allocatedAt: new Date().toISOString(),
        });
      }

      const inserted = await tx
        .insert(letters)
        .values({
          letterCode,
          category: params.category,
          status: params.mode === 'REGISTER' ? 'REGISTERED' : 'DRAFT',
          officialNumber,
          externalOriginalNumber:
            params.category === 'INCOMING' ? params.externalOriginalNumber || null : null,
          letterTypeId: params.letterTypeId,
          departmentId: params.departmentId,
          classificationId: params.classificationId,
          letterDate: params.letterDate,
          registrationDate: params.registrationDate,
          subject: params.subject,
          sender: params.sender,
          recipient: params.recipient,
          destination: params.destination,
          summary: params.summary,
          adminNotes: params.adminNotes || '',
          numberingRuleId: selectedRuleId,
          sequenceNumber: allocatedSeq,
          numberingComponentsJson: componentsJson,
          createdByUid: params.userUid,
          createdByName: params.userName,
        })
        .returning();

      const createdLetter = inserted[0];
      if (requestId) {
        await tx.insert(letterRequests).values({ requestId, fingerprint, letterId: createdLetter.id });
      }

      await recordAuditLog({
        userUid: params.userUid,
        userName: params.userName,
        userRole: params.userRole,
        action: params.mode === 'REGISTER' ? 'REGISTER_LETTER' : 'CREATE_DRAFT',
        entityType: 'LETTER',
        entityId: String(createdLetter.id),
        description:
          params.mode === 'REGISTER'
            ? `Menerbitkan nomor surat resmi ${officialNumber}`
            : `Membuat draft surat ${letterCode}`,
        afterValue: createdLetter,
      }, tx);

      return createdLetter;
    }));
  } catch (error) {
    if (error instanceof DuplicateRequestError) throw error;
    if (error instanceof PlanError) throw error;
    if (error instanceof PublicError) throw error;
    console.error('Transaction failed in createOrRegisterLetter:', databaseFailure(error) ?? 'transaction_error');
    throw new Error(
      error instanceof Error ? error.message : 'Gagal menyimpan atau menerbitkan surat.',
      { cause: error }
    );
  }
}

export async function publishDraftLetter(params: {
  restrictedDepartment?: number;
  letterId: number;
  numberingRuleId?: number;
  userUid: string;
  userName: string;
  userRole: string;
}) {
  try {
    return await letterWrites.run(currentTenant().id, () => db.transaction(async (tx) => {
      const existingRows = await tx.select().from(letters).where(eq(letters.id, params.letterId)).for('update');
      const existing = existingRows[0];
      if (!existing) {
        throw new PublicError('Surat tidak ditemukan.');
      }
      if (params.restrictedDepartment != null && existing.departmentId !== params.restrictedDepartment) {
        throw new PublicError('Departemen surat telah berubah.');
      }
      await checkWrite(tx, existing.category, 'registrations');
      if (existing.status !== 'DRAFT') {
        throw new PublicError('Hanya surat berstatus Draft yang dapat diterbitkan nomor resminya.');
      }

      const { dept, lType, lClass } = await activeReferences(tx, existing, params.userRole);
      const [comp] = await tx.select().from(companySettings);

      validatePublication(existing);
      const rule = await selectRule(tx, existing.category, existing.letterDate, params.numberingRuleId, existing.numberingRuleId);
      const { year, month } = parseLetterDateParts(existing.letterDate);
      const scopeKey = buildScopeKey(rule.scopeType, dept.code, lType.code);
      const { periodYear, periodMonth } = buildPeriodKeys(rule.resetPeriod, year, month);
      const counterKey = `${rule.id}:${scopeKey}:${periodYear}:${periodMonth}`;

      const updatedCounters = await tx
        .insert(numberingCounters)
        .values({
          counterKey,
          ruleId: rule.id,
          scopeKey,
          periodYear,
          periodMonth,
          lastSequence: 1,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [numberingCounters.tenantId, numberingCounters.counterKey],
          set: {
            lastSequence: sql`${numberingCounters.lastSequence} + 1`,
            updatedAt: new Date(),
          },
        })
        .returning();

      const allocatedSeq = updatedCounters[0].lastSequence;
      const formattedResult = formatLetterNumber({
        template: rule.formatTemplate,
        separator: rule.separator,
        digitPadding: rule.digitPadding,
        sequence: allocatedSeq,
        companyCode: comp?.companyCode || 'NTM',
        deptCode: dept.code,
        typeCode: lType.code,
        classCode: lClass.code,
        year,
        month,
      });

      await checkNumber(tx, formattedResult.formatted);
      const componentsJson = JSON.stringify({
        ...formattedResult.components,
        ruleId: rule.id,
        ruleName: rule.name,
        scopeType: rule.scopeType,
        resetPeriod: rule.resetPeriod,
        allocatedAt: new Date().toISOString(),
      });

      const updatedRows = await tx
        .update(letters)
        .set({
          status: 'REGISTERED',
          officialNumber: formattedResult.formatted,
          numberingRuleId: rule.id,
          sequenceNumber: allocatedSeq,
          numberingComponentsJson: componentsJson,
          updatedAt: new Date(),
        })
        .where(eq(letters.id, existing.id))
        .returning();

      const updatedLetter = updatedRows[0];

      await recordAuditLog({
        userUid: params.userUid,
        userName: params.userName,
        userRole: params.userRole,
        action: 'REGISTER_LETTER',
        entityType: 'LETTER',
        entityId: String(existing.id),
        description: `Menerbitkan draft surat ${existing.letterCode} menjadi nomor resmi ${formattedResult.formatted}`,
        beforeValue: existing,
        afterValue: updatedLetter,
      }, tx);

      return updatedLetter;
    }));
  } catch (error) {
    if (error instanceof PlanError) throw error;
    if (error instanceof PublicError) throw error;
    console.error('Transaction failed in publishDraftLetter:', databaseFailure(error) ?? 'transaction_error');
    throw new Error(
      error instanceof Error ? error.message : 'Gagal menerbitkan nomor surat dari draft.',
      { cause: error }
    );
  }
}

export async function updateLetterDetails(params: {
  restrictedDepartment?: number;
  letterId: number;
  subject: string;
  sender: string;
  recipient: string;
  destination: string;
  summary: string;
  adminNotes: string;
  externalOriginalNumber?: string;
  letterDate?: string;
  departmentId?: number;
  letterTypeId?: number;
  classificationId?: number;
  userUid: string;
  userName: string;
  userRole: string;
}) {
  try {
    return await db.transaction(async tx => {
      const existingRows = await tx.select().from(letters).where(and(eq(letters.id, params.letterId),
        params.userRole === 'STAFF' ? and(eq(letters.departmentId, params.restrictedDepartment!), visibleClassificationFilter()) : undefined
      )).for('update');
      const existing = existingRows[0];
      if (!existing) {
        throw new PublicError('Surat tidak ditemukan.');
      }
      await checkWrite(tx, existing.category);
      if (existing.status === 'CANCELLED') {
        throw new PublicError('Surat yang telah dibatalkan tidak dapat diubah kembali.');
      }

      // If REGISTERED, officialNumber and numbering components remain immutable
      const updateData: Record<string, unknown> = {
        subject: params.subject,
        sender: params.sender,
        recipient: params.recipient,
        destination: params.destination,
        summary: params.summary,
        adminNotes: params.adminNotes,
        updatedAt: new Date(),
      };

      if (existing.category === 'INCOMING' && params.externalOriginalNumber !== undefined) {
        if (existing.status === 'REGISTERED' && params.externalOriginalNumber.trim().length < 2) {
          throw new PublicError('Nomor asli pengirim wajib diisi.');
        }
        updateData.externalOriginalNumber = params.externalOriginalNumber;
      }

      if (existing.status === 'DRAFT') {
        const departmentId = params.departmentId ?? existing.departmentId;
        if (params.userRole === 'STAFF' && departmentId !== params.restrictedDepartment)
          throw new PublicError('Departemen surat di luar hak akses Anda.');
        await activeReferences(tx, {
          category: existing.category, departmentId,
          letterTypeId: params.letterTypeId ?? existing.letterTypeId,
          classificationId: params.classificationId ?? existing.classificationId,
        }, params.userRole);
        if (params.letterDate) updateData.letterDate = params.letterDate;
        if (params.departmentId) updateData.departmentId = params.departmentId;
        if (params.letterTypeId) updateData.letterTypeId = params.letterTypeId;
        if (params.classificationId) updateData.classificationId = params.classificationId;
      }

      const updatedRows = await tx
        .update(letters)
        .set(updateData)
        .where(and(eq(letters.id, params.letterId), eq(letters.status, existing.status),
          eq(letters.departmentId, existing.departmentId)))
        .returning();

      const updated = updatedRows[0];
      if (!updated) throw new PublicError('Status atau departemen surat berubah. Muat ulang surat.');

      await recordAuditLog({
        userUid: params.userUid,
        userName: params.userName,
        userRole: params.userRole,
        action: 'UPDATE_LETTER',
        metadata: {changedFields: Object.keys(updateData).filter(k => k !== 'updatedAt' &&
          existing[k as keyof typeof existing] !== updated[k as keyof typeof updated])},
        entityType: 'LETTER',
        entityId: String(existing.id),
        description: `Memperbarui informasi surat ${existing.officialNumber || existing.letterCode}`,
        beforeValue: existing,
        afterValue: updated,
      }, tx);

      return updated;
    });
  } catch (error) {
    if (error instanceof PlanError) throw error;
    if (error instanceof PublicError) throw error;
    console.error('Failed to update letter details:', process.env.NODE_ENV === 'production' ? undefined : error);
    throw new Error(
      error instanceof Error ? error.message : 'Gagal memperbarui data surat.',
      { cause: error }
    );
  }
}

export async function cancelLetter(params: {
  letterId: number;
  reason: string;
  userUid: string;
  userName: string;
  userRole: string;
}) {
  try {
    return await db.transaction(async (tx) => {
      const existingRows = await tx.select().from(letters).where(eq(letters.id, params.letterId)).for('update');
      const existing = existingRows[0];
      if (!existing) {
        throw new PublicError('Surat tidak ditemukan.');
      }
      await checkWrite(tx, existing.category);
      if (existing.status === 'CANCELLED') {
        throw new PublicError('Surat ini sudah berstatus Dibatalkan.');
      }

      // IMPORTANT RULE: Cancelled letter keeps its officialNumber permanently so it is never reused
      const updatedRows = await tx
        .update(letters)
        .set({
          status: 'CANCELLED',
          cancelledAt: new Date(),
          cancelledBy: params.userName,
          cancellationReason: params.reason.trim(),
          updatedAt: new Date(),
        })
        .where(eq(letters.id, params.letterId))
        .returning();

      const updated = updatedRows[0];

      await recordAuditLog({
        userUid: params.userUid,
        userName: params.userName,
        userRole: params.userRole,
        action: 'CANCEL_LETTER',
        entityType: 'LETTER',
        entityId: String(existing.id),
        description: `Membatalkan surat ${existing.officialNumber || existing.letterCode}`,
        beforeValue: existing,
        afterValue: updated,
        reason: params.reason.trim(),
      }, tx);

      return updated;
    });
  } catch (error) {
    if (error instanceof PlanError) throw error;
    if (error instanceof PublicError) throw error;
    console.error('Failed to cancel letter:', process.env.NODE_ENV === 'production' ? undefined : error);
    throw new Error(
      error instanceof Error ? error.message : 'Gagal membatalkan surat.',
      { cause: error }
    );
  }
}

// ISO dates are stored as text. A bounded range can use the tenant/date index.
function dateConditions(year?: string, month?: string) {
  const validMonth = month && /^(0[1-9]|1[0-2])$/.test(month);
  if (year && /^\d{4}$/.test(year)) {
    const prefix = validMonth ? year + '-' + month : year;
    return [gte(letters.letterDate, prefix + (validMonth ? '-01' : '-01-01')),
            lte(letters.letterDate, prefix + (validMonth ? '-31' : '-12-31'))];
  }
  return [
    year && year !== 'ALL' ? ilike(letters.letterDate, `${year}-%`) : undefined,
    validMonth ? ilike(letters.letterDate, `____-${month}-%`) : undefined,
  ];
}

export async function queryLetters(filters: {
  restrictedContent?: boolean;
  report?: boolean;
  compact?: boolean;
  sortField?: 'officialNumber' | 'subject' | 'letterDate';
  sortDir?: 'asc' | 'desc';
  search?: string;
  category?: string;
  departmentId?: number;
  letterTypeId?: number;
  classificationId?: number;
  status?: string;
  month?: string;
  year?: string;
  dateFrom?: string;
  dateTo?: string;
  page?: number;
  limit?: number;
}) {
  try {

    const page = Math.max(1, filters.page || 1);
    const limit = Math.max(1, Math.min(200, filters.limit || 10));
    const offset = (page - 1) * limit;

    const conditions = [];
    if (filters.restrictedContent) conditions.push(visibleClassificationFilter());
    if (filters.category && filters.category !== 'ALL') conditions.push(eq(letters.category, filters.category));
    if (filters.departmentId) conditions.push(eq(letters.departmentId, filters.departmentId));
    if (filters.letterTypeId) conditions.push(eq(letters.letterTypeId, filters.letterTypeId));
    if (filters.classificationId) conditions.push(eq(letters.classificationId, filters.classificationId));
    if (filters.status && filters.status !== 'ALL') conditions.push(eq(letters.status, filters.status));
    if (filters.dateFrom) conditions.push(gte(letters.letterDate, filters.dateFrom));
    if (filters.dateTo) conditions.push(lte(letters.letterDate, filters.dateTo));
    conditions.push(...dateConditions(filters.year, filters.month));
    if (filters.search?.trim()) {
      const q = `%${filters.search.trim()}%`;
      conditions.push(or(
        ilike(letters.officialNumber, q), ilike(letters.externalOriginalNumber, q),
        ilike(letters.letterCode, q), ilike(letters.subject, q),
        ilike(letters.sender, q), ilike(letters.recipient, q), ilike(letters.destination, q),
      ));
    }

    const where = conditions.length > 0 ? and(...conditions) : undefined;

    const sortColumn = filters.sortField === 'subject' ? sql`lower(${letters.subject})`
      : filters.sortField === 'officialNumber' ? sql`lower(coalesce(${letters.officialNumber}, ''))`
      : letters.letterDate;
    const direction = filters.sortDir === 'asc' ? asc : desc;
    return await db.transaction(async tx => {
      if (!filters.report) {
        // Count substring matches during the same scan. Without a search the
        // separate count lets PostgreSQL use the ordered index for pagination.
        const search = !!filters.search?.trim();
        const pageRows = await tx.select({
          letter: letters, department: departments, letterType: letterTypes,
          classification: letterClassifications,
          matched: search ? sql<number>`count(*) over ()`.mapWith(Number) : sql<null>`null`,
        }).from(letters)
          .leftJoin(departments, eq(departments.id, letters.departmentId))
          .leftJoin(letterTypes, eq(letterTypes.id, letters.letterTypeId))
          .leftJoin(letterClassifications, eq(letterClassifications.id, letters.classificationId))
          .where(where).orderBy(direction(sortColumn), direction(letters.id)).limit(limit).offset(offset);
        const total = pageRows[0]?.matched ?? (offset === 0 && pageRows.length < limit
          ? pageRows.length : (await tx.select({ total: count() }).from(letters).where(where))[0].total);
        const files = new Map<number, (typeof letterAttachments.$inferSelect)[]>();
        if (pageRows.length) {
          const attachments = await tx.select().from(letterAttachments)
            .where(inArray(letterAttachments.letterId, pageRows.map(r => r.letter.id)));
          for (const file of attachments) {
            const group = files.get(file.letterId) ?? [];
            group.push(file);
            files.set(file.letterId, group);
          }
        }
        const items = pageRows.map(({letter, department, letterType, classification}) => ({
          ...letter, department, letterType, classification, attachments: files.get(letter.id) ?? [],
        }));
        return { items, total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) };
      }
      const rows = tx.select().from(letters).where(where).orderBy(direction(sortColumn), direction(letters.id));
      const compact = filters.report && filters.compact;
      const rawRows = compact ? await tx.select({
        id: letters.id, tenantId: letters.tenantId, letterCode: letters.letterCode,
        officialNumber: letters.officialNumber, externalOriginalNumber: letters.externalOriginalNumber,
        status: letters.status, category: letters.category, departmentId: letters.departmentId,
        letterTypeId: letters.letterTypeId, classificationId: letters.classificationId,
        letterDate: letters.letterDate, registrationDate: letters.registrationDate, subject: letters.subject,
        sender: letters.sender, recipient: letters.recipient, destination: letters.destination,
        createdByUid: letters.createdByUid, createdByName: letters.createdByName,
        cancellationReason: letters.cancellationReason,
      }).from(letters).where(where).orderBy(direction(sortColumn), direction(letters.id))
        : await rows;
      const total = rawRows.length;
      const totalPages = Math.max(1, Math.ceil(total / limit));
      if (!rawRows.length) return { items: [], total, page, limit, totalPages };

      const allDepts = await tx.select().from(departments);
      const allTypes = await tx.select().from(letterTypes);
      const allClass = await tx.select().from(letterClassifications);
      const reference = ({code, name}: {code: string; name: string}) => ({code, name});
      const deptMap = new Map(allDepts.map(d => [d.id, compact ? reference(d) : d]));
      const typeMap = new Map(allTypes.map(t => [t.id, compact ? reference(t) : t]));
      const classMap = new Map(allClass.map(c => [c.id, compact ? {code: c.code} : c]));

      const items = rawRows.map((row) => ({
        ...row,
        department: deptMap.get(row.departmentId) || null,
        letterType: typeMap.get(row.letterTypeId) || null,
        classification: classMap.get(row.classificationId) || null,
        attachments: [],
      }));

      return { items, total, page, limit, totalPages };
    }, { isolationLevel: 'repeatable read' });
  } catch (error) {
    console.error('Database query failed in queryLetters:', databaseFailure(error) ?? 'query_error');
    throw new Error('Gagal memuat daftar surat dari database.', { cause: error });
  }
}

export async function getLetterDetailById(letterId: number, staffDepartment: number | undefined, restricted: boolean, fullHistory = false) {
  try {
    const rows = await db.select().from(letters).where(and(eq(letters.id, letterId),
      staffDepartment == null ? undefined : eq(letters.departmentId, staffDepartment),
      restricted ? visibleClassificationFilter() : undefined
    ));
    const row = rows[0];
    if (!row) return null;

    const [dept] = await db.select().from(departments).where(eq(departments.id, row.departmentId));
    const [lType] = await db.select().from(letterTypes).where(eq(letterTypes.id, row.letterTypeId));
    const [lClass] = await db
      .select()
      .from(letterClassifications)
      .where(eq(letterClassifications.id, row.classificationId));
    const attachments = await db
      .select()
      .from(letterAttachments)
      .where(eq(letterAttachments.letterId, row.id))
      .orderBy(desc(letterAttachments.createdAt));
    const historyLogs = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.entityType, 'LETTER'), eq(auditLogs.entityId, String(row.id))))
      .orderBy(desc(auditLogs.createdAt));

    return {
      ...row,
      department: dept || null,
      letterType: lType || null,
      classification: lClass || null,
      attachments,
      // Snapshots can contain text from an earlier classification or department.
      historyLogs: fullHistory && !restricted ? historyLogs.map(safeAudit) : historyLogs.map(log => ({
        ...log, beforeValueJson: null, afterValueJson: null, metadataJson: null,
        description: 'Aktivitas surat', reason: null,
      })),
    };
  } catch (error) {
    console.error('Database query failed in getLetterDetailById:', process.env.NODE_ENV === 'production' ? undefined : error);
    throw new Error('Gagal memuat detail surat.', { cause: error });
  }
}

export async function getDashboardAnalytics(filters: {
  showAudit: boolean;
  restrictedContent?: boolean;
  year?: string;
  month?: string;
  departmentId?: number;
}) {
  try {

    const targetYear = filters.year || String(officeYear());
    const targetMonth = filters.month && filters.month !== 'ALL' ? filters.month.padStart(2, '0') : null;

    // Push year + dept filter to SQL — avoids loading all-time data into memory
    const sqlConds = [];
    if (filters.restrictedContent) sqlConds.push(visibleClassificationFilter());
    sqlConds.push(...dateConditions(targetYear, targetMonth ?? undefined));
    if (targetMonth && !/^(0[1-9]|1[0-2])$/.test(targetMonth)) sqlConds.push(sql`false`);
    if (filters.departmentId) sqlConds.push(eq(letters.departmentId, filters.departmentId));
    const whereLetters = and(...sqlConds);

    const { groups, latest, allDepts, allTypes, recentAudits } = await db.transaction(async tx => {
      const month = sql<string>`substring(${letters.letterDate}, 6, 2)`;
      const groups = await tx.select({
        month, departmentId: letters.departmentId, letterTypeId: letters.letterTypeId,
        status: letters.status, category: letters.category, n: count(),
      }).from(letters).where(whereLetters)
        .groupBy(month, letters.departmentId, letters.letterTypeId, letters.status, letters.category);
      const latest = await tx.select().from(letters).where(whereLetters)
        .orderBy(desc(letters.letterDate), desc(letters.id)).limit(7);
      const allDepts = await tx.select().from(departments);
      const allTypes = await tx.select().from(letterTypes);
      const recentAudits = filters.restrictedContent || !filters.showAudit ? [] :
        await tx.select({id:auditLogs.id,userName:auditLogs.userName,userRole:auditLogs.userRole,
          action:auditLogs.action,entityType:auditLogs.entityType,description:auditLogs.description,
          createdAt:auditLogs.createdAt}).from(auditLogs).orderBy(desc(auditLogs.createdAt),desc(auditLogs.id)).limit(10);
      return { groups, latest, allDepts, allTypes, recentAudits };
    }, { isolationLevel: 'repeatable read' });

    const deptMap = Object.fromEntries(allDepts.map((d) => [d.id, d]));
    const typeMap = Object.fromEntries(allTypes.map((t) => [t.id, t]));


    const kpis = { totalLetters: 0, totalRegistered: 0, totalDraft: 0, totalCancelled: 0,
      outgoingCount: 0, incomingCount: 0, internalCount: 0 };
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
    const monthlySeries = months.map((month, i) => ({
      month, monthNumber: String(i + 1).padStart(2, '0'), outgoing: 0, incoming: 0, internal: 0, total: 0,
    }));
    const byDepartment = allDepts.filter(d => !filters.departmentId || filters.departmentId === d.id)
      .map(({id,code,name}) => ({id, code, name, total: 0, outgoing: 0, incoming: 0, internal: 0, cancelled: 0}));
    const byType = allTypes.map(({id,code,name}) => ({id, code, name, count: 0}));
    const departmentsById = new Map(byDepartment.map(d => [d.id, d]));
    const typesById = new Map(byType.map(t => [t.id, t]));
    for (const { n, departmentId, letterTypeId, category, status, month } of groups) {
      kpis.totalLetters += n;
      if (status === 'REGISTERED') {
        kpis.totalRegistered += n;
        if (category === 'OUTGOING') kpis.outgoingCount += n;
        if (category === 'INCOMING') kpis.incomingCount += n;
        if (category === 'INTERNAL') kpis.internalCount += n;
      }
      if (status === 'DRAFT') kpis.totalDraft += n;
      if (status === 'CANCELLED') kpis.totalCancelled += n;
      const dept = departmentsById.get(departmentId);
      const type = typesById.get(letterTypeId);
      if (type) type.count += n;
      if (dept && status === 'CANCELLED') dept.cancelled += n;
      for (const bucket of [dept, monthlySeries[Number(month) - 1]]) {
        if (!bucket) continue;
        bucket.total += n;
        if (category === 'OUTGOING') bucket.outgoing += n;
        if (category === 'INCOMING') bucket.incoming += n;
        if (category === 'INTERNAL') bucket.internal += n;
      }
    }
    const recentLetters = latest.map(l => ({
      ...l, department: deptMap[l.departmentId] || null, letterType: typeMap[l.letterTypeId] || null,
    }));

    return {
      kpis,
      monthlySeries,
      byDepartment,
      byType,
      recentLetters,
      recentAudits: recentAudits.map(row => ({...row, description:auditDescription(row.entityType,row.description)})),
    };
  } catch (error) {
    console.error('Database query failed in getDashboardAnalytics:', databaseFailure(error) ?? 'query_error');
    throw new Error('Gagal memuat data analitik dashboard.', { cause: error });
  }
}

export async function ensureInitialAdmin(): Promise<void> {
  if (process.env.NODE_ENV === 'production' && (!process.env.INITIAL_ADMIN_PASSWORD || process.env.INITIAL_ADMIN_PASSWORD.trim().length < 12 || process.env.INITIAL_ADMIN_PASSWORD.length > 128)) {
    console.warn('[INIT] Pembuatan admin awal dilewati. Atur INITIAL_ADMIN_PASSWORD unik sepanjang 12–128 karakter.');
    return;
  }
  const email = process.env.INITIAL_ADMIN_EMAIL || 'admin@nosurat.local';
  const name  = process.env.INITIAL_ADMIN_NAME  || 'Administrator';
  const pass  = process.env.INITIAL_ADMIN_PASSWORD || 'Admin123!';

  // Create this specific email if it doesn't exist yet (safe to re-run)
  const existing = await db.select().from(users).where(eq(users.email, email));
  if (existing.length > 0) return;

  const depts = await db.select().from(departments);
  await db.insert(users).values({
    uid: `admin-init-${Date.now()}`,
    name,
    email,
    passwordHash: hashPassword(pass),
    roleCode: 'SUPER_ADMIN',
    departmentId: depts[0]?.id ?? null,
    isActive: true,
    isDemo: false,
  }).onConflictDoNothing();

  console.log(`[INIT] Admin created → ${email}`);
}

export async function ensureIndexes(): Promise<void> {
  const indexes = [
    sql`CREATE INDEX IF NOT EXISTS tenant_letter_order ON letters(tenant_id, letter_date DESC, id DESC)`,
    sql`CREATE INDEX IF NOT EXISTS tenant_dashboard_totals ON letters(tenant_id, letter_date)
        INCLUDE (department_id, letter_type_id, status, category, classification_id)`,
    sql`CREATE INDEX IF NOT EXISTS tenant_attachment_letter ON letter_attachments(tenant_id, letter_id)`,
    sql`CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC)`,
    sql`CREATE INDEX IF NOT EXISTS idx_audit_logs_entity ON audit_logs(entity_type, entity_id)`,
    sql`CREATE INDEX IF NOT EXISTS idx_letters_dept_status ON letters(department_id, status)`,
    sql`CREATE INDEX IF NOT EXISTS idx_letters_letter_date ON letters(letter_date DESC)`,
    sql`CREATE INDEX IF NOT EXISTS idx_letters_official_number ON letters(official_number) WHERE official_number IS NOT NULL`,
    sql`CREATE INDEX IF NOT EXISTS idx_letters_created_by ON letters(created_by_uid)`,
  ];
  for (const stmt of indexes) {
    await maintenance.execute(stmt);
  }
}
