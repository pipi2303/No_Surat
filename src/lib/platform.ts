import { termStatus, type Term } from './subscriptionTerm.ts';
import type { Limits, Quota, Policy } from './plans.ts';

export type CompanyOverview = {
  slug: string;
  name: string;
  code: string;
  active: boolean;
  version: number;
  plan: Policy['plan'];
  term?: Term;
  limits: Limits;
  usage: Record<Quota, number>;
  admins: number;
  pending: number;
  expired: number;
};
export type CompanyAccess = {
  admins: { id: number; name: string; email: string; active: boolean }[];
  invitations: { id: string; name: string; email: string; expires: string }[];
};
export type Invitation = { id: string; slug: string; token: string; email: string; expires: string };
export function consumption(row: CompanyOverview, key: Quota) {
  return row.usage[key] / (key === 'storage' ? 1048576 : 1);
}

export type PlatformEvent = {
  id: number;
  action: string;
  actor: string;
  description: string;
  at: string;
};

export function onboardingStatus(row: Pick<CompanyOverview, 'active' | 'admins' | 'pending' | 'term'>) {
  if (!row.active) return 'Ditangguhkan';
  if (termStatus(row.term) === 'expired') return 'Paket berakhir';
  if (row.admins) return 'Aktif';
  return row.pending ? 'Menunggu aktivasi' : 'Perlu admin';
}

export function tenantMetrics(rows: CompanyOverview[], today?: string) {
  const status = (row: CompanyOverview) => termStatus(row.term, today);
  const metrics = [
    ['all', 'Total perusahaan', () => true],
    ['active', 'Perusahaan aktif', r => r.active && status(r) !== 'expired' && r.admins > 0],
    ['inactive', 'Ditangguhkan', r => !r.active],
    ['needsAdmin', 'Belum ada admin aktif', r => r.active && !r.admins],
    ['pending', 'Ada undangan terbuka', r => r.pending > 0],
    ['expired', 'Ada undangan kedaluwarsa', r => r.expired > 0],
    ['trial', 'Uji coba berjalan', r => r.active && r.term?.kind === 'trial' && status(r) !== 'expired'],
    ['ending', 'Berakhir dalam ≤ 7 hari', r => r.active && status(r) === 'ending'],
    ['ended', 'Paket berakhir', r => r.active && status(r) === 'expired'],
    ['limit', 'Mencapai kuota', r => (Object.keys(r.limits) as Quota[]).some(
      k => r.limits[k] !== null && consumption(r, k) >= r.limits[k]!)],
  ] satisfies [string, string, (row: CompanyOverview) => boolean][];
  return metrics.map(([id, label, matches]) => ({ id, label, matches, count: rows.filter(matches).length }));
}
