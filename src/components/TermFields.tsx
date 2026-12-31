import React from 'react';
import { officeDate } from '../lib/letterDates.ts';
import type { Term } from '../lib/subscriptionTerm.ts';

const field = 'mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm';

export function TermFields({term, onChange}: {term?: Term; onChange: (term: Term) => void}) {
  return <div className="col-span-full space-y-2">
    <div className="grid gap-3 sm:grid-cols-2">
      <label>Masa berlaku
        <select className={field} value={term?.kind ?? ''} onChange={e => {
          const kind = e.target.value;
          onChange(kind === 'trial' || kind === 'subscription' ? {kind, until: term?.until ?? ''} : null);
        }}>
          <option value="">Tanpa batas waktu</option>
          <option value="trial">Uji coba</option>
          <option value="subscription">Langganan berjangka</option>
        </select>
      </label>
      {term && <label>Hari terakhir akses (WIB)
        <input type="date" required className={field} min={officeDate()} max="9999-12-31"
          value={term.until} onChange={e => onChange({...term, until: e.target.value})}/>
      </label>}
    </div>
    {term && <p className="text-xs text-slate-600">Akses berhenti pukul 00.00 WIB pada hari berikutnya. Data perusahaan tetap disimpan.</p>}
  </div>;
}
