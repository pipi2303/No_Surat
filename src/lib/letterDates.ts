export const officeTimeZone = 'Asia/Jakarta';
const calendar = new Intl.DateTimeFormat('sv-SE', {
  timeZone: officeTimeZone, year: 'numeric', month: '2-digit', day: '2-digit',
});

export function officeDate(now = new Date()) {
  return calendar.format(now);
}

export function officeYear(now = new Date()) {
  return Number(officeDate(now).slice(0, 4));
}

type DatedRule = { id: number; category: string; isActive: boolean; effectiveDate: string };

// Specific rules take precedence over ALL. Multiple formats starting on the
// same date remain selectable, earlier versions are retained for backdating.
export function applicableRules<T extends DatedRule>(rules: T[], category: string, date: string): T[] {
  const eligible = rules.filter(r => r.isActive && r.effectiveDate <= date &&
    (r.category === category || r.category === 'ALL'));
  const specific = eligible.filter(r => r.category === category);
  const candidates = specific.length ? specific : eligible;
  const newest = candidates.reduce((latest, r) => r.effectiveDate > latest ? r.effectiveDate : latest, '');
  return candidates.filter(r => r.effectiveDate === newest).sort((a, b) => a.id - b.id);
}
