import type { RoleCode } from '../types.ts';
import type { Features } from './plans.ts';

export const roles = ['SUPER_ADMIN', 'ADMIN_GA_HRD', 'STAFF', 'AUDITOR'] as const;
export const superAdmins: readonly RoleCode[] = ['SUPER_ADMIN'];
export const admins: readonly RoleCode[] = [...superAdmins, 'ADMIN_GA_HRD'];
export const editors: readonly RoleCode[] = [...admins, 'STAFF'];
export const reviewers: readonly RoleCode[] = [...admins, 'AUDITOR'];

export function knownRole(value: string): value is RoleCode {
  return roles.some((role) => role === value);
}

export function restrictedContent(role: RoleCode) {
  return !admins.includes(role);
}

// Local UI projection only. Never mutate the subscription or grant a disabled feature.
export function roleFeatures(role: RoleCode, features: Features): Features {
  if (admins.includes(role)) return features;
  return { ...features, json: false, print: false, csv: false, excel: false };
}

export const rolePermissions = [
  ['report:view', 'Lihat laporan', 'Laporan', roles],
  ['report:export', 'Ekspor laporan', 'Laporan', admins],
  ['attachment:delete', 'Hapus lampiran', 'Surat', admins],
  ['company:edit', 'Ubah identitas perusahaan', 'Pengaturan', superAdmins],
  ['system:test', 'Jalankan uji sistem', 'Pengaturan', superAdmins],
] as const;

export const bases = ['STAFF', 'AUDITOR', 'ADMIN_GA_HRD'] as const;
export type RoleBase = (typeof bases)[number];
export const baseLabels: Record<RoleBase, string> = {
  STAFF: 'Staff',
  AUDITOR: 'Auditor',
  ADMIN_GA_HRD: 'Admin GA/HRD',
};
export const actions = {
  'letter:create': ['Buat draft', editors],
  'letter:edit': ['Ubah surat', editors],
  'letter:register': ['Terbitkan nomor resmi', editors],
  'letter:cancel': ['Batalkan surat', admins],
  'attachment:download': ['Pratinjau dan unduh lampiran', roles],
  'attachment:upload': ['Unggah lampiran', editors],
  'attachment:delete': ['Hapus lampiran', admins],
  'report:view': ['Lihat laporan', roles],
  'report:export': ['Ekspor dan cetak surat atau laporan', admins],
  'audit:view': ['Baca audit sesuai lingkup', reviewers],
  'master:manage': ['Kelola master dan aturan nomor', admins],
  'user:view': ['Lihat daftar pengguna', admins],
} as const;
export type Action = keyof typeof actions;
export const actionKeys = Object.keys(actions) as Action[];
export function availableActions(base: RoleCode) {
  return actionKeys.filter((key) => (actions[key][1] as readonly RoleCode[]).includes(base));
}
export type CustomRole = { id: string; name: string; base: RoleBase; grants: Action[]; revision: number };

// Read access to existing archives survives a downgrade. Writes still check quotas in the transaction.
export function effectiveActions(base: RoleCode, enabled: Features, selected?: readonly Action[]) {
  return availableActions(base).filter(action => {
    if (selected && !selected.includes(action)) return false;
    switch (action) {
      case 'report:view': return enabled.reports;
      case 'report:export': return enabled.json || enabled.print || (enabled.reports && (enabled.csv || enabled.excel));
      case 'audit:view': return enabled.auditTrail;
      case 'attachment:upload':
      case 'attachment:delete': return enabled.attachments;
      default: return true;
    }
  });
}
