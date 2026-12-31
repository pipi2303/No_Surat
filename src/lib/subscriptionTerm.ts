import { officeDate } from './letterDates.ts';

export type Term = { kind: 'trial' | 'subscription'; until: string } | null;

export function termStatus(term?: Term, today = officeDate()) {
  if (!term) return 'unlimited';
  const days = (Date.parse(term.until) - Date.parse(today)) / 86400000;
  if (!Number.isFinite(days) || days < 0) return 'expired';
  return days <= 7 ? 'ending' : 'current';
}

export function termLabel(term?: Term) {
  if (!term) return 'Tanpa batas waktu';
  const date = term.until.split('-').reverse().join('/');
  return (term.kind === 'trial' ? 'Uji coba' : 'Langganan') + ' hingga ' + date + ' WIB';
}

export function planLabel(plan: string) {
  return plan === 'Starter' ? 'Basic' : plan;
}
