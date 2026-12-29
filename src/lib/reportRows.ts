import type { LetterRecord } from '../types.ts';

export type ReportRow = Record<string, string | number>;
export const categories = { INCOMING: 'Surat Masuk', OUTGOING: 'Surat Keluar', INTERNAL: 'Surat Internal' };

export type ReportLetter = Pick<LetterRecord, 'id' | 'letterCode' | 'officialNumber' | 'externalOriginalNumber'
  | 'status' | 'category' | 'departmentId' | 'letterTypeId' | 'classificationId' | 'letterDate'
  | 'registrationDate' | 'subject' | 'sender' | 'recipient' | 'destination' | 'createdByName'
  | 'createdByUid' | 'cancellationReason'> & {
    department?: {code:string; name:string} | null;
    letterType?: {code:string; name:string} | null;
    classification?: {code:string} | null;
  };

export function groupLetters(tab: 'BY_CATEGORY' | 'BY_TYPE' | 'BY_DEPARTMENT' | 'MONTHLY_RECAP', letters: ReportLetter[], annual = false): ReportRow[] {
  const groups = new Map<string, ReportRow>();
  for (const l of letters) {
    const entry = tab === 'BY_TYPE' ? l.letterType : l.department;
    const period = l.letterDate.slice(0, annual ? 4 : 7);
    const key = tab === 'BY_CATEGORY' ? l.category : tab === 'MONTHLY_RECAP' ? period
      : String(tab === 'BY_TYPE' ? l.letterTypeId : l.departmentId);
    if (!groups.has(key)) {
      const row: ReportRow = {};
      if (tab === 'BY_CATEGORY') row.Kategori = categories[l.category];
      else {
        if (tab === 'MONTHLY_RECAP') row[annual ? 'Tahun' : 'Bulan'] = period;
        else row[tab === 'BY_TYPE' ? 'Jenis Surat' : 'Departemen'] = entry ? entry.code + ' - ' + entry.name : '-';
        Object.assign(row, { Masuk: 0, Keluar: 0, Internal: 0 });
      }
      groups.set(key, Object.assign(row, { Terdaftar: 0, Draft: 0, Dibatalkan: 0, Total: 0 }));
    }
    const row = groups.get(key)!;
    const status = { REGISTERED: 'Terdaftar', DRAFT: 'Draft', CANCELLED: 'Dibatalkan' }[l.status];
    row[status] = Number(row[status]) + 1;
    if (tab !== 'BY_CATEGORY') {
      const category = { INCOMING: 'Masuk', OUTGOING: 'Keluar', INTERNAL: 'Internal' }[l.category];
      row[category] = Number(row[category]) + 1;
    }
    row.Total = Number(row.Total) + 1;
  }
  return [...groups.values()].sort((a,b) => String(Object.values(a)[0]).localeCompare(String(Object.values(b)[0]), 'id'));
}

export function toCSV(rows: object[]) {
  if (!rows.length) return '';
  const quote = (value: unknown) => {
    const text = String(value ?? '');
    const safe = /^\s*[=+@-]|^[\t\r\n]/.test(text) ? "'" + text : text;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  const keys = Object.keys(rows[0]);
  return '\uFEFF' + [keys.map(quote).join(','), ...rows.map(row =>
    keys.map(key => quote(Reflect.get(row, key))).join(','))].join('\r\n');
}

export function agendaRows(letters: ReportLetter[]) {
  return letters.map((l, idx) => ({
      No: idx + 1,
      'ID Registrasi': l.letterCode,
      'Nomor Surat Resmi': l.officialNumber || '[DRAFT]',
      'Nomor Asli Pengirim (Surat Masuk)': l.externalOriginalNumber || '-',
      Kategori:
        l.category === 'OUTGOING'
          ? 'Surat Keluar'
          : l.category === 'INCOMING'
          ? 'Surat Masuk'
          : 'Surat Internal',
      'Status Administratif':
        l.status === 'REGISTERED'
          ? 'Terdaftar'
          : l.status === 'DRAFT'
          ? 'Draft'
          : 'Dibatalkan',
      Departemen: l.department ? `${l.department.code} - ${l.department.name}` : '-',
      'Jenis Surat': l.letterType ? `${l.letterType.code} - ${l.letterType.name}` : '-',
      Klasifikasi: l.classification?.code || '-',
      'Tanggal Surat': l.letterDate,
      'Tanggal Registrasi': l.registrationDate,
      Perihal: l.subject,
      Pengirim: l.sender,
      Penerima: l.recipient,
      Tujuan: l.destination,
      'Pencatat': l.createdByName,
      'Alasan Pembatalan': l.cancellationReason || '-',
    }));
}
