import type { SheetData } from 'write-excel-file/browser';

export function reportSheet(rows: object[]): SheetData {
  if (!rows.length) return [];
  const keys = Object.keys(rows[0]);
  return [
    keys.map(value => ({ type: String, value, fontWeight: 'bold' })),
    ...rows.map(row => keys.map(key => {
      const value = (row as Record<string, unknown>)[key];
      if (value == null) return null;
      if (typeof value === 'number') return { type: Number, value };
      // User-supplied text must remain a literal, including leading "=".
      return { type: String, value: String(value) };
    })),
  ];
}
