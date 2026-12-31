import { TermFields } from './TermFields.tsx';
import { planLabel, termLabel, termStatus, type Term } from '../lib/subscriptionTerm.ts';
import React, { useEffect, useRef, useState } from 'react';
import { Building2, Copy, RefreshCw, Search, X } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { useFormGuard } from '../lib/formGuard.ts';
import { keys, plans, quotaLabels, quotas } from '../lib/plans.ts';
import {
  onboardingStatus,
  type PlatformEvent,
  consumption,
  type CompanyAccess,
  type CompanyOverview,
  type Invitation,
} from '../lib/platform.ts';

const url = '/api/platform';
const field = 'mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm';
const button =
  'inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50';
const primary =
  'inline-flex items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50';
const number = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 });
const date = (value: string) =>
  new Date(value).toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta',
    dateStyle: 'medium',
    timeStyle: 'short',
  }) + ' WIB';
type Panel =
  | { kind: 'new' }
  | { kind: 'link'; invite: Invitation }
  | { kind: 'history'; row: CompanyOverview }
  | { kind: 'admins'; row: CompanyOverview }
  | { kind: 'status'; row: CompanyOverview; admin?: CompanyAccess['admins'][number] };

function Usage({ row }: { row: CompanyOverview }) {
  return (
    <div className="grid grid-cols-2 gap-x-5 gap-y-3 md:grid-cols-4">
      {quotas.map((k) => {
        const value = consumption(row, k);
        const limit = row.limits[k];
        const full = limit !== null && value >= limit;
        const width = limit === null ? 0 : limit === 0 ? 100 : Math.min(100, (value / limit) * 100);
        return (
          <div key={k}>
            <div className="text-xs text-slate-500">{quotaLabels[k]}</div>
            <div className={`my-1 tabular-nums font-semibold ${full ? 'text-amber-800' : ''}`}>
              {value > 0 && value < 0.01 ? '< 0,01' : number.format(value)}{' '}
              <span className="text-xs text-slate-500 font-normal">
                / {limit === null ? 'tanpa batas' : number.format(limit)}
              </span>
            </div>
            {limit !== null && (
              <div className="h-1.5 rounded bg-slate-100">
                <div
                  className={`h-full rounded ${full ? 'bg-amber-500' : 'bg-blue-600'}`}
                  style={{ width: width + '%' }}
                />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function PlatformView({
  onPackage,
  onUsers,
}: {
  onPackage: (slug: string) => void;
  onUsers: () => void;
}) {
  const [rows, setRows] = useState<CompanyOverview[]>([]);
  const [panel, setPanel] = useState<Panel>();
  const [events, setEvents] = useState<PlatformEvent[]>([]);
  const [more, setMore] = useState(false);
  const [access, setAccess] = useState<CompanyAccess>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [query, setQuery] = useState('');
  const [term, setTerm] = useState<Term>(null);
  const [filter, setFilter] = useState('all');
  const guard = useFormGuard(busy);
  const focus = useRef<HTMLDivElement>(null);
  const target = panel && 'row' in panel ? panel.row : undefined;
  const activation =
    panel?.kind === 'link'
      ? location.origin + '/#activate/' + panel.invite.slug + '/' + panel.invite.token
      : '';

  async function refresh(signal?: AbortSignal) {
    const list = await apiRequest<CompanyOverview[]>(url, { signal });
    if (!signal?.aborted) setRows(list);
  }
  useEffect(() => {
    const controller = new AbortController();
    refresh(controller.signal)
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (panel) focus.current?.focus();
  }, [panel]);

  async function run(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await task();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  function open(next?: Panel) {
    guard.saved();
    setError('');
    setMessage('');
    setTerm(null);
    setPanel(next);
  }
  function close() {
    if (!guard.canLeave()) return;
    open();
  }
  function history(row: CompanyOverview, before?: number) {
    run(async () => {
      const page = await apiRequest<{ items: PlatformEvent[]; more: boolean }>(
        url + '/' + row.slug + '/history' + (before ? '?before=' + before : ''),
      );
      setEvents((prev) => (before ? [...prev, ...page.items] : page.items));
      setMore(page.more);
      if (!before) open({ kind: 'history', row });
    });
  }
  function showAdmins(row: CompanyOverview) {
    run(async () => {
      setAccess(await apiRequest<CompanyAccess>(url + '/' + row.slug + '/admins'));
      open({ kind: 'admins', row });
    });
  }
  function issue(body: object) {
    run(async () => {
      const path = target ? url + '/' + target.slug + '/invitations' : url;
      const invite = await apiRequest<Invitation>(path, { method: 'POST', body: JSON.stringify(body) });
      open({ kind: 'link', invite });
      setQuery('');
      setFilter('all');
      await refresh();
    });
  }
  function revoke(email: string, invitationId: string) {
    if (!target || !window.confirm('Cabut undangan untuk ' + email + '?')) return;
    run(async () => {
      await apiRequest(url + '/' + target.slug + '/invitations', {
        method: 'DELETE',
        body: JSON.stringify({ email, invitationId }),
      });
      setAccess(
        (prev) => prev && { ...prev, invitations: prev.invitations.filter((i) => i.email !== email) },
      );
      setMessage('Undangan dicabut.');
      await refresh();
    });
  }
  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const values = Object.fromEntries(new FormData(e.currentTarget));
    if (panel?.kind === 'new') return issue({...values, term});
    if (panel?.kind !== 'status') return issue(values);
    const { row, admin } = panel;
    run(async () => {
      const path = url + '/' + row.slug + (admin ? '/admins/' + admin.id : '/status');
      await apiRequest(path, {
        method: 'PUT',
        body: JSON.stringify({
          reason: values.reason,
          active: !(admin ?? row).active,
          version: admin ? undefined : row.version,
        }),
      });
      open();
      setMessage('Status diperbarui untuk ' + (admin?.email ?? row.name) + '.');
      await refresh();
    });
  }

  const active = rows.filter((r) => r.active);
  const available = active.filter(r => termStatus(r.term) !== 'expired');
  const trial = (r: CompanyOverview) => r.active && r.term?.kind === 'trial' && termStatus(r.term) !== 'expired';
  const ending = (r: CompanyOverview) => r.active && termStatus(r.term) === 'ending';
  const expired = (r: CompanyOverview) => r.active && termStatus(r.term) === 'expired';
  const atLimit = (r: CompanyOverview) =>
    quotas.some((k) => r.limits[k] !== null && consumption(r, k) >= r.limits[k]!);
  const visible = rows.filter((r) => {
    const status = onboardingStatus(r);
    const matches =
      filter === 'all' ||
      (filter === 'trial' && trial(r)) ||
      (filter === 'ending' && ending(r)) ||
      (filter === 'ended' && expired(r)) ||
      (filter === 'active' && status === 'Aktif') ||
      (filter === 'inactive' && !r.active) ||
      (filter === 'pending' && r.pending > 0) ||
      (filter === 'expired' && r.expired > 0) ||
      (filter === 'limit' && atLimit(r)) ||
      (filter === 'needsAdmin' && r.active && !r.admins);
    return (
      matches && [r.slug, r.name, r.code, r.plan, planLabel(r.plan)].join(' ').toLowerCase().includes(query.trim().toLowerCase())
    );
  });
  const changing = panel?.kind === 'status' ? (panel.admin ?? panel.row) : undefined;

  return (
    <div className="space-y-5 text-sm">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold text-blue-700">Platform Owner</p>
          <h2 className="mt-1 text-2xl font-bold">Kelola Perusahaan</h2>
        </div>
        <div className="flex gap-2">
          <button className={button} disabled={busy || !!panel} onClick={() => run(() => refresh())}>
            <RefreshCw size={14} /> Muat ulang
          </button>
          <button className={primary} disabled={busy || !!panel} onClick={() => open({ kind: 'new' })}>
            <Building2 size={16} /> Tambah perusahaan
          </button>
        </div>
      </header>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        {[
          ['Perusahaan aktif', available.filter((r) => r.admins > 0).length],
          ['Belum ada admin aktif', active.filter((r) => !r.admins).length],
          ['Undangan kedaluwarsa', rows.reduce((n, r) => n + r.expired, 0)],
          ['Ditangguhkan', rows.length - active.length],
          ['Undangan terbuka', rows.reduce((n, r) => n + r.pending, 0)],
          ['Uji coba berjalan', rows.filter(trial).length],
          ['Berakhir dalam ≤ 7 hari', rows.filter(ending).length],
          ['Paket berakhir', rows.filter(expired).length],
          ['Mencapai kuota', rows.filter(atLimit).length],
        ].map(([label, value]) => (
          <div key={label} className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">{label}</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums">
              {busy && !rows.length ? '…' : value}
            </div>
          </div>
        ))}
      </div>

      {panel && (
        <div
          ref={focus}
          tabIndex={-1}
          className="scroll-mt-20 space-y-4 rounded-xl border border-blue-200 bg-white p-5 outline-none"
        >
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-base font-bold">
              {panel.kind === 'new'
                ? 'Perusahaan baru'
                : panel.kind === 'link'
                  ? 'Tautan aktivasi Super Admin'
                  : panel.kind === 'history'
                    ? 'Riwayat platform · ' + panel.row.name
                    : panel.kind === 'admins'
                      ? 'Super Admin · ' + panel.row.name
                      : 'Ubah status · ' + (panel.admin?.email ?? panel.row.name)}
            </h3>
            <button aria-label="Tutup panel" disabled={busy} className={button} onClick={close}>
              <X size={16} />
            </button>
          </div>
          {panel.kind === 'history' ? (
            <>
              <p className="text-xs text-slate-500">
                Tindakan operator dan aktivasi Super Admin. Waktu ditampilkan dalam WIB.
              </p>
              {!events.length && <p>Belum ada aktivitas platform.</p>}
              <ol className="divide-y divide-slate-100">
                {events.map((event) => (
                  <li key={event.id} className="py-3 break-words">
                    <p className="font-medium">{event.description}</p>
                    <p className="mt-1 text-xs text-slate-500">
                      {event.actor} · {date(event.at)}
                    </p>
                  </li>
                ))}
              </ol>
              {more && (
                <button
                  className={button}
                  disabled={busy}
                  onClick={() => history(panel.row, events.at(-1)?.id)}
                >
                  Riwayat sebelumnya
                </button>
              )}
            </>
          ) : panel.kind === 'link' ? (
            <>
              <p>
                Kirim secara pribadi kepada <strong>{panel.invite.email}</strong>. Tautan ini hanya
                ditampilkan sekali dan berlaku sampai {date(panel.invite.expires)}.
              </p>
              <input
                className={field}
                aria-label="Tautan aktivasi"
                readOnly
                value={activation}
                onFocus={(e) => e.target.select()}
              />
              <button
                className={primary}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(activation);
                    setMessage('Tautan disalin.');
                  } catch {
                    setError('Pilih teks tautan dan salin secara manual.');
                  }
                }}
              >
                <Copy size={15} /> Salin tautan
              </button>
            </>
          ) : (
            <>
              {panel.kind === 'admins' && access && (
                <fieldset disabled={busy} className="space-y-2">
                  {access.admins.map((a) => (
                    <div
                      key={a.id}
                      className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2"
                    >
                      <div>
                        <strong>{a.name}</strong> · {a.active ? 'Aktif' : 'Nonaktif'}
                        <p className="break-all text-xs text-slate-600">{a.email}</p>
                      </div>
                      <button
                        className={button}
                        onClick={() => {
                          if (guard.canLeave()) open({ kind: 'status', row: panel.row, admin: a });
                        }}
                      >
                        {a.active ? 'Nonaktifkan' : 'Aktifkan'}
                      </button>
                    </div>
                  ))}
                  {access.invitations.map((i) => (
                    <div
                      key={i.email}
                      className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2"
                    >
                      <div className="break-all">
                        {i.email}
                        <p className="text-xs text-slate-500">
                          {Date.parse(i.expires) > Date.now() ? 'Berlaku sampai' : 'Kedaluwarsa'}{' '}
                          {date(i.expires)}
                        </p>
                      </div>
                      <div className="flex gap-2">
                        <button
                          className={button}
                          onClick={() => {
                            if (guard.canLeave() && window.confirm('Ganti tautan lama dengan tautan baru?'))
                              issue({ name: i.name, email: i.email, previous: i.id });
                          }}
                        >
                          Terbitkan ulang
                        </button>
                        <button className={button} onClick={() => revoke(i.email, i.id)}>
                          Cabut
                        </button>
                      </div>
                    </div>
                  ))}
                </fieldset>
              )}
              <form key={panel.kind} onSubmit={submit} onChange={() => guard.mark()}>
                <fieldset disabled={busy} className="space-y-4">
                  {panel.kind === 'status' ? (
                    <>
                      <p className="rounded-lg bg-amber-50 p-3 text-amber-950">
                        {changing?.active
                          ? panel.admin
                            ? 'Sesi admin akan dicabut. Akun tidak dapat masuk hingga diaktifkan kembali.'
                            : 'Semua sesi dan undangan perusahaan akan dicabut. Arsip tetap tersimpan.'
                          : 'Akses dibuka kembali. Pengguna harus masuk ulang.'}
                      </p>
                      <label className="block">
                        Alasan perubahan
                        <input name="reason" required minLength={5} maxLength={300} className={field} />
                      </label>
                    </>
                  ) : (
                    <>
                      {panel.kind === 'new' && (
                        <div className="grid gap-3 sm:grid-cols-2">
                          <label>
                            Nama perusahaan
                            <input className={field} name="name" required minLength={3} maxLength={150} />
                          </label>
                          <label>
                            Kode login
                            <input
                              className={field}
                              name="slug"
                              required
                              pattern="[a-z0-9][a-z0-9\-]{0,47}"
                              placeholder="contoh-utama"
                              title="Huruf kecil, angka, dan tanda hubung"
                            />
                          </label>
                          <label>
                            Kode penomoran
                            <input
                              className={field}
                              name="code"
                              required
                              minLength={2}
                              maxLength={12}
                              placeholder="CU"
                            />
                          </label>
                          <label>
                            Paket awal
                            <select name="plan" className={field} defaultValue="Enterprise">
                              {keys(plans).map((p) => (
                                <option key={p} value={p}>{planLabel(p)}</option>
                              ))}
                            </select>
                          </label>
                          <TermFields term={term} onChange={value => {guard.mark(); setTerm(value);}} />
                        </div>
                      )}
                      <div className="grid gap-3 sm:grid-cols-2">
                        <label>
                          Nama Super Admin
                          <input
                            className={field}
                            required
                            name={panel.kind === 'new' ? 'adminName' : 'name'}
                            minLength={3}
                            maxLength={100}
                          />
                        </label>
                        <label>
                          Email Super Admin
                          <input className={field} required type="email" name="email" maxLength={254} />
                        </label>
                      </div>
                      <p className="text-xs text-slate-600">
                        Bagikan tautan aktivasi secara manual. Undangan berlaku 24 jam. Gunakan Terbitkan
                        ulang untuk mengganti tautan lama.
                      </p>
                    </>
                  )}
                  <button type="submit" className={primary}>
                    {busy
                      ? 'Memproses…'
                      : panel.kind === 'new'
                        ? 'Buat perusahaan'
                        : panel.kind === 'admins'
                          ? 'Buat undangan'
                          : changing?.active
                            ? panel.admin
                              ? 'Nonaktifkan admin'
                              : 'Tangguhkan perusahaan'
                            : 'Aktifkan kembali'}
                  </button>
                </fieldset>
              </form>
            </>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="rounded-lg bg-emerald-50 p-3 text-emerald-800">
          {message}
        </p>
      )}
      {!panel && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative min-w-48 flex-1">
              <Search size={15} className="absolute left-3 top-3 text-slate-400" />
              <input
                type="search"
                aria-label="Cari perusahaan"
                placeholder="Cari nama, kode, atau paket"
                className={field + ' mt-0 pl-9'}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <select
              className={button}
              aria-label="Filter perusahaan"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="all">Semua perusahaan</option>
              <option value="active">Aktif</option>
              <option value="inactive">Ditangguhkan</option>
              <option value="needsAdmin">Belum ada admin aktif</option>
              <option value="expired">Undangan kedaluwarsa</option>
              <option value="pending">Ada undangan</option>
              <option value="trial">Uji coba berjalan</option>
              <option value="ending">Berakhir dalam ≤ 7 hari</option>
              <option value="ended">Paket berakhir</option>
              <option value="limit">Mencapai kuota</option>
            </select>
          </div>
          {visible.map((row) => (
            <article key={row.slug} className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="font-bold">{row.name}</h3>
                  <p className="mt-1 break-all text-xs text-slate-500">
                    {row.slug} · {planLabel(row.plan)} · {row.admins} admin aktif · {row.pending} undangan terbuka
                    {row.expired > 0 && <span className="text-amber-800"> · {row.expired} kedaluwarsa</span>}
                  </p>
                  <p className={expired(row) || ending(row) ? 'mt-1 text-xs font-semibold text-amber-800' : 'mt-1 text-xs text-slate-600'}>
                    {termLabel(row.term)}{ending(row) && ' · Segera berakhir'}
                  </p>
                </div>
                <span
                  className={`rounded-full px-3 py-1 text-xs font-semibold ${row.active && !expired(row) && row.admins ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-800'}`}
                >
                  {onboardingStatus(row)}
                </span>
              </div>
              {row.active && !expired(row) && !row.admins && (
                <p className="text-xs text-amber-800">
                  {row.pending
                    ? 'Konfirmasi aktivasi dengan penerima undangan.'
                    : 'Buka Kelola admin untuk mengaktifkan admin atau menerbitkan undangan.'}
                </p>
              )}
              <Usage row={row} />
              <fieldset className="flex flex-wrap gap-2 border-t border-slate-100 pt-3" disabled={busy}>
                {row.active && (
                  <>
                    <button className={button} onClick={() => onPackage(row.slug)}>
                      {expired(row) ? 'Perpanjang paket' : 'Atur paket'}
                    </button>
                    <button
                      className={button}
                      disabled={expired(row)}
                      onClick={() => (row.slug === 'main' ? onUsers() : showAdmins(row))}
                    >
                      Kelola admin
                    </button>
                  </>
                )}
                <button className={button} onClick={() => history(row)}>
                  Riwayat platform
                </button>
                {row.slug !== 'main' && (
                  <button
                    className={button + (row.active ? ' text-red-700' : ' text-emerald-700')}
                    onClick={() => open({ kind: 'status', row })}
                  >
                    {row.active ? 'Tangguhkan' : 'Aktifkan kembali'}
                  </button>
                )}
              </fieldset>
            </article>
          ))}
          {!busy && !visible.length && !error && (
            <p className="py-8 text-center text-slate-500">Tidak ada perusahaan yang cocok.</p>
          )}
        </section>
      )}
    </div>
  );
}
