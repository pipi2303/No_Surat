import { TermFields } from './TermFields.tsx';
import { planLabel, termLabel, termStatus } from '../lib/subscriptionTerm.ts';
import React, { useEffect, useState } from 'react';
import { CheckCircle2, RefreshCw } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { useFormGuard } from '../lib/formGuard.ts';
import { evaluate, featureLabels, features, keys, plans, quotaLabels, quotas,
  type Feature, type Policy, type Settings } from '../lib/plans.ts';

type Access = { operator: boolean; slugs: string[]; own: string };
const field = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm disabled:bg-slate-100';
const number = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 });

export function SubscriptionView({ onSaved, initialSlug = '' }: { initialSlug?: string; onSaved: () => Promise<unknown> }) {
  const [access, setAccess] = useState<Access>();
  const [slug, setSlug] = useState(initialSlug);
  const [saved, setSaved] = useState<Settings>();
  const [draft, setDraft] = useState<Policy>();
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);
  const guard = useFormGuard(saving);
  const operator = access?.operator;
  const dirty = draft !== saved?.policy;
  const url = '/api/subscriptions';

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    async function load() {
      try {
        setError('');
        setSaved(undefined);
        setDraft(undefined);
        const info = await apiRequest<Access>(url, { signal });
        if (signal.aborted) return;
        setAccess(info);
        const data = await apiRequest<Settings>(url + '/' + (slug || info.own), { signal });
        if (signal.aborted) return;
        setSaved(data);
        setDraft(data.policy);
      } catch (e: any) {
        if (!signal.aborted) setError(e.message);
      }
    }
    load();
    return () => controller.abort();
  }, [slug, reload]);

  function reset(target: string) {
    if (dirty && !window.confirm('Buang perubahan yang belum disimpan?')) return;
    guard.saved();
    setSuccess(false);
    setSlug(target);
    setReload(n => n + 1);
  }

  function edit(changes: Partial<Policy>) {
    guard.mark();
    setSuccess(false);
    setError('');
    setDraft({ ...draft!, ...changes });
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!draft || !saved || saving) return;
    const { plan, addons, blocked, limits, disabled } = draft;
    const payload = operator ? { plan, addons, blocked, limits, term: draft.term ?? null }
      : { disabled: disabled.filter(k => evaluate(draft).grants[k]) };
    if (evaluate(saved.policy).enabled.google && !evaluate(draft).enabled.google &&
        !window.confirm('Pengguna Google harus masuk kembali dengan kata sandi. Lanjutkan?')) return;
    setSaving(true);
    setError('');
    try {
      const result = await apiRequest<Settings>(url + '/' + saved.slug, {
        method: 'PUT', body: JSON.stringify({ ...payload, revision: saved.revision }),
      });
      setSaved(result);
      setDraft(result.policy);
      guard.saved();
      setSuccess(true);
      if (saved.slug === access?.own) await onSaved();
    } catch (e: any) { setError(e.message); }
    finally { setSaving(false); }
  }

  const effective = draft && evaluate(draft);
  function accessMode(k: Feature, value: string) {
    const addons = draft!.addons.filter(item => item !== k);
    const blocked = draft!.blocked.filter(item => item !== k);
    if (value === 'addon') addons.push(k);
    if (value === 'block') blocked.push(k);
    edit({ addons, blocked });
  }

  return <form onSubmit={submit} className="space-y-5 text-sm">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="text-xl font-bold">Paket & Fitur</h2>
        <p className="mt-1 text-slate-500">{operator ? 'Pengaturan platform' : 'Pengaturan perusahaan'} · {saved?.slug || slug || access?.own}</p>
      </div>
      <div className="flex gap-2">
        {operator && <select aria-label="Perusahaan" className={field} disabled={saving}
          value={slug || access?.own} onChange={e => reset(e.target.value)}>
          {access?.slugs.map(s => <option key={s}>{s}</option>)}
        </select>}
        <button type="button" disabled={saving} onClick={() => reset(slug)} className={field + ' flex items-center gap-2'}>
          <RefreshCw size={14}/> Muat ulang
        </button>
      </div>
    </header>
    {!saved && !error && <p>Memuat paket perusahaan…</p>}
    {saved && draft && effective && <fieldset disabled={saving} className="min-w-0 space-y-5">
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-semibold">Pemakaian dan batas paket</h3>
          {operator ? <select aria-label="Paket" className={field} value={draft.plan}
            onChange={e => edit({ plan: e.target.value as Policy['plan'], limits: {} })}>
            {keys(plans).map(p => <option key={p} value={p}>{planLabel(p)}</option>)}
          </select> : <strong className="text-blue-700">{planLabel(draft.plan)}</strong>}
        </div>
        <div className="mt-4 space-y-3 rounded-lg bg-slate-50 p-3">
          <p className="font-medium">Saat ini · {termLabel(saved.policy.term)}</p>
          {termStatus(saved.policy.term) === 'ending' && <p className="text-amber-800">Masa berlaku tersisa maksimal 7 hari. Hubungi pengelola platform untuk perpanjangan.</p>}
          {termStatus(saved.policy.term) === 'expired' && <p className="text-amber-800">Akses telah berakhir. Perpanjangan mencabut sesi, tautan reset, dan undangan lama. Terbitkan ulang undangan jika diperlukan.</p>}
          {operator && saved.slug !== 'main' && <TermFields term={draft.term} onChange={term => edit({ term })}/>}
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {quotas.map(k => {
            const used = saved.usage[k] / (k === 'storage' ? 1048576 : 1);
            const limit = effective.limits[k];
            const full = limit !== null && used >= limit;
            return <div key={k} className="rounded-lg border border-slate-200 p-3">
              <div className="text-xs text-slate-600">{quotaLabels[k]}</div>
              <p className="my-2 font-semibold tabular-nums">{used > 0 && used < 0.01 ? '< 0,01' : number.format(used)} / {limit === null ? 'Tanpa batas' : number.format(limit)}</p>
              {limit !== null && <div className="mb-3 h-1.5 rounded-full bg-slate-100">
                <div className={`h-full rounded-full ${full ? 'bg-amber-500' : 'bg-blue-600'}`}
                  style={{ width: (limit === 0 ? 100 : Math.min(100, used / limit * 100)) + '%' }}/>
              </div>}
              {operator && <input type="number" aria-label={quotaLabels[k]} min={0} max={10000000} step={1}
                className={field + ' w-full'} value={limit ?? ''} placeholder="Tanpa batas"
                onChange={e => edit({ limits: { ...draft.limits, [k]: e.target.value === '' ? null : Number(e.target.value) } })}/>}
              {full && <p className="mt-2 text-xs text-amber-800">Batas tercapai. Penambahan diblokir.</p>}
            </div>;
          })}
        </div>
        <p className="mt-3 text-xs text-slate-500">Registrasi mengikuti bulan penerbitan WIB. Pembatalan tetap dihitung.
          {operator && ' Kosongkan batas untuk kuota tak terbatas. Mengganti paket mengatur ulang kuota dan mempertahankan pilihan fitur.'}</p>
      </section>
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <h3 className="font-semibold">Fitur perusahaan</h3>
        <p className="mt-1 text-xs text-slate-500">Arsip dan lampiran lama tetap dapat dibaca sesuai hak akses. Pencatatan audit selalu aktif.</p>
        <div className="mt-3 divide-y divide-slate-100">
          {features.map(k => {
            const included = plans[draft.plan].included.includes(k);
            const active = effective.enabled[k];
            const available = effective.grants[k];
            const dependent = (k === 'csv' || k === 'excel') && !effective.enabled.reports;
            return <div key={k} className="flex flex-wrap items-center justify-between gap-2 py-3">
              <div>
                <div className="font-medium">{featureLabels[k]}</div>
                <div className={active ? 'text-xs text-emerald-700' : 'text-xs text-slate-500'}>
                  {active ? 'Aktif' : !available ? 'Tidak tersedia' : dependent ? 'Memerlukan laporan' : 'Dinonaktifkan perusahaan'}
                </div>
              </div>
              {operator ? <select aria-label={featureLabels[k]} className={field}
                value={draft.blocked.includes(k) ? 'block' : draft.addons.includes(k) ? 'addon' : 'plan'}
                onChange={e => accessMode(k, e.target.value)}>
                <option value="plan">Paket · {included ? 'aktif' : 'nonaktif'}</option>
                <option value="addon">Add-on</option>
                <option value="block">Blokir</option>
              </select> : <input type="checkbox" className="h-5 w-5 accent-blue-700" aria-label={featureLabels[k]}
                disabled={!available || dependent} checked={active} onChange={e => edit({
                  disabled: e.target.checked ? draft.disabled.filter(x => x !== k) : [...draft.disabled,k],
                })}/>}
            </div>;
          })}
        </div>
      </section>
    </fieldset>}
    <footer className="sticky bottom-2 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      {error ? <p role="alert" className="text-red-700">{error}</p> : success ?
        <p role="status" className="flex items-center gap-2 text-emerald-700"><CheckCircle2 size={16}/> Perubahan tersimpan untuk {saved?.slug}.</p>
        : <p className="text-xs text-slate-500">{dirty ? 'Perubahan belum disimpan' : 'Menu pengguna lain diperbarui saat halaman dimuat ulang.'}</p>}
      <button type="submit" disabled={!dirty || saving || !saved} className="rounded-lg bg-blue-700 px-4 py-2 font-semibold text-white disabled:opacity-50">
        {saving ? 'Menyimpan…' : 'Simpan perubahan'}
      </button>
    </footer>
  </form>;
}
