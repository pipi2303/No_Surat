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
