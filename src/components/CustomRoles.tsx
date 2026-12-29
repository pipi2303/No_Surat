import { useState, type FormEvent } from 'react';
import { ArrowLeft, Plus, ShieldCheck } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { useFormGuard } from '../lib/formGuard.ts';
import {
  actions,
  availableActions,
  bases,
  baseLabels,
  type RoleBase,
  type CustomRole,
  type Action,
} from '../lib/roleAccess.ts';

type Props = {
  roles: CustomRole[];
  members: (id: string) => number;
  back: () => void;
  refresh: () => Promise<void>;
  notify: (message: string) => void;
};
const scope = {
  STAFF: 'Arsip publik dan internal dalam departemen pengguna.',
  AUDITOR: 'Arsip publik dan internal lintas departemen. Audit hanya menampilkan ringkasan.',
  ADMIN_GA_HRD:
    'Semua departemen dan klasifikasi, termasuk surat rahasia. Audit menampilkan rincian lengkap jika diaktifkan.',
};
const blank = () => ({ name: '', base: 'STAFF' as RoleBase, grants: [] as Action[], id: '', revision: 0 });
export function CustomRoles({ roles, members, back, refresh, notify }: Props) {
  const [form, setForm] = useState<CustomRole>(blank);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const guard = useFormGuard(saving);
  function select(role = blank()) {
    if (!guard.canLeave()) return;
    guard.saved();
    setForm(role);
    setError('');
  }
  async function save(event: FormEvent, remove = false) {
    event.preventDefault();
    if (saving) return;
    const { id, name, base, grants, revision } = form;
    if (remove && !confirm('Hapus peran khusus ini?')) return;
    if (
      !remove &&
      id &&
      members(id) &&
      !confirm('Perubahan ini mengakhiri sesi ' + members(id) + ' pengguna. Simpan perubahan?')
    )
      return;
    setSaving(true);
    setError('');
    try {
      await apiRequest('/api/custom-roles' + (id ? '/' + id : ''), {
        method: remove ? 'DELETE' : id ? 'PUT' : 'POST',
        body: JSON.stringify(remove ? { revision } : { name, base, grants, ...(id ? { revision } : {}) }),
      });
      guard.saved();
      setForm(blank());
      await refresh();
      notify(remove ? 'Peran dihapus.' : 'Peran disimpan. Tetapkan peran di formulir pengguna.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Peran gagal disimpan.');
    } finally {
      setSaving(false);
    }
  }
  const count = members(form.id);
  return (
    <section inert={saving} className="space-y-4 text-sm">
      <button
        type="button"
        className="flex items-center gap-2 text-blue-700 font-semibold"
        onClick={() => {
          if (guard.canLeave()) {
            guard.saved();
            back();
          }
        }}
      >
        <ArrowLeft size={16} />
        Kembali ke pengguna
      </button>
      <div className="grid items-start gap-5 lg:grid-cols-3">
        <div className="rounded-xl bg-white border border-slate-200 p-4 space-y-3">
          <div className="flex justify-between items-center">
            <h2 className="font-bold">Peran khusus ({roles.length})</h2>
            <button
              type="button"
              onClick={() => select()}
              className="inline-flex gap-1 items-center text-blue-700 font-semibold"
            >
              <Plus size={16} />
              Baru
            </button>
          </div>
          {!roles.length && (
            <p className="text-slate-500 text-xs">Belum ada peran khusus di perusahaan ini.</p>
          )}
          {roles.map((role) => (
            <button
              key={role.id}
              onClick={() => select(role)}
              aria-pressed={role.id === form.id}
              className="w-full text-left rounded-lg border border-slate-200 px-3 py-2 hover:bg-slate-50 aria-pressed:bg-blue-50 aria-pressed:border-blue-500"
            >
              <strong className="break-words">{role.name}</strong>
              <span className="block text-xs text-slate-500">
                {baseLabels[role.base]} · {members(role.id)} pengguna
              </span>
            </button>
          ))}
        </div>
        <form
          onChangeCapture={guard.mark}
          onSubmit={(e) => save(e)}
          className="lg:col-span-2 bg-white rounded-xl border border-slate-200 p-5 space-y-5"
        >
          <h2 className="flex items-center gap-2 font-bold text-base">
            <ShieldCheck className="text-blue-700" size={20} />
            {form.id ? 'Ubah peran' : 'Buat peran khusus'}
          </h2>
          <div className="grid sm:grid-cols-2 gap-4">
            <label className="font-semibold text-xs">
              Nama peran
              <input
                required
                minLength={3}
                maxLength={60}
                placeholder="Contoh: Petugas Draft"
                className="block mt-1 rounded-lg border border-slate-300 p-2 w-full font-normal"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </label>
            <label className="font-semibold text-xs">
              Peran dasar
              <select
                disabled={!!form.id}
                className="block mt-1 rounded-lg border border-slate-300 p-2 w-full font-normal"
                value={form.base}
                onChange={(e) => setForm({ ...form, base: e.target.value as RoleBase, grants: [] })}
              >
                {bases.map((base) => (
                  <option key={base} value={base}>
                    {baseLabels[base]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="p-3 rounded-lg bg-blue-50 text-blue-950 text-xs leading-relaxed">
            <strong>Akses baca bawaan</strong>
            <p>{scope[form.base]}</p>
            <p>Dashboard dan data master dapat dilihat. Izin tambahan tetap mengikuti paket perusahaan.</p>
          </div>
          <fieldset>
            <legend className="mb-2 font-semibold">Izin tambahan</legend>
            <div className="grid sm:grid-cols-2 gap-2">
              {availableActions(form.base).map((action) => {
                const checked = form.grants.includes(action);
                return (
                  <label
                    key={action}
                    className="flex items-center gap-2 p-2 text-xs border border-slate-200 rounded-lg cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      className="accent-blue-700"
                      checked={checked}
                      onChange={() =>
                        setForm({
                          ...form,
                          grants: checked
                            ? form.grants.filter((k) => k !== action)
                            : [...form.grants, action],
                        })
                      }
                    />
                    {actions[action][0]}
                  </label>
                );
              })}
            </div>
          </fieldset>
          {count > 0 && (
            <p className="text-xs text-amber-800">
              Peran digunakan oleh {count} pengguna. Pindahkan mereka sebelum menghapus peran.
            </p>
          )}
          {error && (
            <p role="alert" className="text-red-700">
              {error}
            </p>
          )}
          <div className="flex flex-wrap gap-4">
            <button className="bg-blue-700 text-white rounded-lg px-4 py-2 font-semibold">
              {saving ? 'Memproses…' : 'Simpan peran'}
            </button>
            {form.id && (
              <button
                type="button"
                disabled={count > 0}
                className="text-red-700 disabled:opacity-40"
                onClick={(e) => save(e, true)}
              >
                Hapus peran
              </button>
            )}
          </div>
        </form>
      </div>
    </section>
  );
}
