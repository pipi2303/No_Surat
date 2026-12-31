export const featureLabels = {
  OUTGOING: 'Surat keluar', INCOMING: 'Surat masuk', INTERNAL: 'Surat internal',
  attachments: 'Kelola lampiran', reports: 'Laporan', csv: 'Ekspor CSV',
  excel: 'Ekspor Excel', print: 'Cetak / PDF', json: 'Ekspor JSON surat',
  auditTrail: 'Audit lengkap',
};
export const quotaLabels = {
  users: 'Pengguna aktif', departments: 'Departemen aktif',
  registrations: 'Registrasi per bulan', storage: 'Penyimpanan (MiB)',
};
export type Feature = keyof typeof featureLabels;
export type Quota = keyof typeof quotaLabels;
export type Limits = Record<Quota, number | null>;
export type Features = Record<Feature, boolean>;
export const keys = <T extends object>(obj: T) => Object.keys(obj) as (keyof T & string)[];
export const features = keys(featureLabels);
export const quotas = keys(quotaLabels);
export const plans: Record<'Starter' | 'Professional' | 'Enterprise', { included: Feature[]; limits: Limits }> = {
  Starter: {
    included: ['OUTGOING', 'reports', 'csv', 'print'],
    limits: { users: 5, departments: 10, registrations: 100, storage: 1024 },
  },
  Professional: {
    included: features,
    limits: { users: 25, departments: 25, registrations: 1000, storage: 10240 },
  },
  Enterprise: {
    included: features,
    limits: { users: null, departments: null, registrations: null, storage: null },
  },
};
export type Policy = {
  term?: import('./subscriptionTerm.ts').Term;
  plan: keyof typeof plans;
  addons: Feature[];
  blocked: Feature[];
  disabled: Feature[];
  limits: Partial<Limits>;
};
export type Settings = { slug: string; policy: Policy; revision: number; usage: Record<Quota, number> };
export const defaultPolicy = (): Policy => ({ plan: 'Enterprise', addons: [], blocked: [], disabled: [], limits: {} });

export function evaluate(policy: Policy) {
  const plan = plans[policy.plan];
  const grants = {} as Features;
  const enabled = {} as Features;
  for (const key of features) {
    grants[key] = (plan.included.includes(key) || policy.addons.includes(key)) && !policy.blocked.includes(key);
    enabled[key] = grants[key] && !policy.disabled.includes(key);
  }
  if (!enabled.reports) enabled.csv = enabled.excel = false;
  return { grants, enabled, limits: { ...plan.limits, ...policy.limits } };
}

export function readPolicy(row?: { policy?: Policy; reports?: boolean; audit_trail?: boolean }): Policy {
  const policy = row?.policy ?? defaultPolicy();
  const blocked = new Set(policy.blocked);
  if (row?.reports === false) blocked.add('reports');
  if (row?.audit_trail === false) blocked.add('auditTrail');
  return { ...policy, blocked: [...blocked].filter(k => features.includes(k)),
    addons: policy.addons.filter(k => features.includes(k)), disabled: policy.disabled.filter(k => features.includes(k)) };
}
