import { useEffect, useState, type FormEvent } from 'react';
import { Monitor, ShieldCheck } from 'lucide-react';
import { apiRequest, setAuthToken } from '../lib/api.ts';
import { useFormGuard } from '../lib/formGuard.ts';
import { Authenticator, RecoveryCodes, type Setup } from './Authenticator.tsx';

type Session = {
  id: string;
  device: string;
  provider: string;
  seen: string;
  expires: string;
  current: boolean;
};
type Status = {
  emailOtp: boolean;
  enabled: boolean;
  available: boolean;
  mandatory: boolean;
  remaining: number;
  sessions: Session[];
};
const labels = {
  enable: 'Aktifkan MFA',
  replace: 'Ganti Authenticator',
  codes: 'Perbarui kode pemulihan',
  disable: 'Nonaktifkan MFA',
  password: 'Ganti kata sandi',
};
type Action = keyof typeof labels;
const button = 'rounded-lg px-3 py-2 text-xs font-semibold text-blue-800 bg-blue-50 hover:bg-blue-100';
const field = 'block w-full border border-slate-300 rounded-lg p-2 mt-1 font-normal';
function time(value: string) {
  return (
    new Date(value).toLocaleString('id-ID', {
      timeZone: 'Asia/Jakarta',
      dateStyle: 'medium',
      timeStyle: 'short',
    }) + ' WIB'
  );
}
export function AccountSecurity({ demo }: { demo: boolean }) {
  const [status, setStatus] = useState<Status>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState<Action>();
  const [otpSent, setOtpSent] = useState(false);
  const [setup, setSetup] = useState<Setup>();
  const [codes, setCodes] = useState<string[]>();
  const [done, setDone] = useState(false);
  const guard = useFormGuard(busy || !!codes || done);
  async function load() {
    try {
      setStatus(await apiRequest<Status>('/api/security'));
    } catch {
      setError('Sesi gagal dimuat. Silakan muat ulang.');
    }
  }
  useEffect(() => {
    void load();
  }, []);
  function choose(next?: Action) {
    guard.saved();
    setAction(next);
    setOtpSent(false);
    setSetup(undefined);
    setError('');
  }
  async function revoke(id: string) {
    if (!confirm(id === 'others' ? 'Akhiri semua sesi lain?' : 'Akhiri sesi perangkat ini?')) return;
    setBusy(true);
    setError('');
    try {
      await apiRequest('/api/security/revoke', { method: 'POST', body: JSON.stringify({ id }) });
      await load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function change(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    if (action === 'password' && data.newPassword !== data.repeat) {
      setError('Konfirmasi kata sandi tidak cocok.');
      return;
    }
    delete data.repeat;
    const start = (action === 'enable' || action === 'replace') && !setup;
    setError('');
    setBusy(true);
    try {
      const result = await apiRequest<{ emailOtp?: boolean; setup?: Setup; codes?: string[] }>('/api/security/change', {
        method: 'POST',
        body: JSON.stringify({ ...data, action: start ? 'setup' : action, ticket: setup?.ticket }),
      });
      if (result.emailOtp) { setOtpSent(true); return; }
      if (result.setup) {
        setSetup(result.setup);
        return;
      }
      form.reset();
      guard.saved();
      setSetup(undefined);
      setAuthToken(null);
      if (result.codes) {
        setCodes(result.codes);
        guard.mark();
      } else setDone(true);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const exit = () => {
    guard.saved();
    location.replace('/');
  };
  if (codes || done)
    return (
      <div className="max-w-md mx-auto bg-white rounded-xl border border-slate-200 p-6 space-y-4">
        <p>Pengaturan diperbarui. Semua sesi telah diakhiri.</p>
        {codes ? (
          <RecoveryCodes codes={codes} label="Sudah disimpan, masuk kembali" done={exit} />
        ) : (
          <button className={button} onClick={exit}>
            Masuk kembali
          </button>
        )}
      </div>
    );
  const starting = (action === 'enable' || action === 'replace') && !setup;
  return (
    <div inert={busy} className="max-w-4xl mx-auto text-sm text-slate-700 space-y-5">
      <h1 className="text-xl font-bold text-slate-900">Keamanan Akun</h1>
      {error && (
        <p role="alert" className="bg-red-50 text-red-800 p-3 rounded-lg">
          {error}
        </p>
      )}
      {status && (
        <>
          <section className="bg-white border border-slate-200 p-5 rounded-xl space-y-4">
            <div className="flex gap-2 items-center">
              <ShieldCheck size={19} className="text-blue-700" />
              <h2 className="font-bold">Verifikasi dua langkah</h2>
              <span className="text-xs px-2 py-1 rounded bg-slate-100">
                {status.enabled ? 'Aktif' : 'Belum aktif'}
              </span>
            </div>
            {status.emailOtp ? <p>Verifikasi wajib melalui OTP email.</p> : status.enabled && (
              <p>
                Tersisa {status.remaining} kode pemulihan.{' '}
                {status.mandatory ? 'MFA wajib untuk akun ini.' : ''}
              </p>
            )}
            {!status.available && (
              <p>
                {demo
                  ? 'Pengaturan keamanan dibatasi untuk akun demo.'
                  : 'Pengelola server perlu mengatur kunci enkripsi MFA.'}
              </p>
            )}
            {!action ? (
              <div className="flex flex-wrap gap-2">
                {!demo && (
                  <button className={button} onClick={() => choose('password')}>
                    Ganti kata sandi
                  </button>
                )}
                {status.available && !status.emailOtp &&
                  (status.enabled
                    ? (['replace', 'codes', ...(!status.mandatory ? ['disable'] : [])] as Action[])
                    : (['enable'] as Action[])
                  ).map((key) => (
                    <button className={button} key={key} onClick={() => choose(key)}>
                      {labels[key]}
                    </button>
                  ))}
              </div>
            ) : (
              <form onSubmit={change} onChangeCapture={guard.mark} className="max-w-md space-y-4">
                <h3 className="font-bold">{labels[action]}</h3>
                <p className="text-xs">Setelah perubahan disimpan, semua perangkat harus masuk kembali.</p>
                <label className="block font-semibold">
                  Kata sandi saat ini
                  <input
                    className={field}
                    type="password"
                    name="password"
                    autoComplete="current-password"
                    required
                  />
                </label>
                {action === 'password' && (
                  <>
                    <label className="block font-semibold">
                      Kata sandi baru
                      <input
                        className={field}
                        type="password"
                        name="newPassword"
                        minLength={12}
                        maxLength={128}
                        placeholder="Minimal 12 karakter"
                        autoComplete="new-password"
                        required
                      />
                    </label>
                    <label className="block font-semibold">
                      Konfirmasi kata sandi
                      <input
                        className={field}
                        type="password"
                        name="repeat"
                        minLength={12}
                        maxLength={128}
                        autoComplete="new-password"
                        required
                      />
                    </label>
                  </>
                )}
                {status.enabled && !starting && (!status.emailOtp || otpSent) && (
                  <label className="block font-semibold">
                    {status.emailOtp ? 'Masukkan OTP dari email (berlaku 5 menit)' : 'Kode Authenticator saat ini atau kode pemulihan'}
                    <input
                      className={field}
                      autoComplete="one-time-code"
                      name="code"
                      required
                      maxLength={32}
                    />
                  </label>
                )}
                {setup && (
                  <>
                    <Authenticator setup={setup} />
                    <label className="block font-semibold">
                      Kode Authenticator baru
                      <input
                        className={field}
                        name="newCode"
                        required
                        inputMode="numeric"
                        pattern="[0-9]{6}"
                        autoComplete="one-time-code"
                      />
                    </label>
                  </>
                )}
                <div className="flex gap-3">
                  <button className="bg-blue-700 text-white rounded-lg py-2 px-4">
                    {status.emailOtp && !otpSent ? 'Kirim OTP ke email' : starting ? 'Tampilkan QR' : 'Simpan perubahan'}
                  </button>
                  <button className={button} type="button" onClick={() => choose()}>
                    Batal
                  </button>
                </div>
              </form>
            )}
          </section>
          <section className="bg-white border border-slate-200 p-5 rounded-xl">
            <div className="flex flex-wrap gap-2 items-center justify-between">
              <h2 className="font-bold">Sesi aktif ({status.sessions.length})</h2>
              {status.sessions.length > 1 && (
                <button className={button} onClick={() => revoke('others')}>
                  Akhiri semua sesi lain
                </button>
              )}
            </div>
            <p className="my-3 text-xs">
              Sesi berakhir setelah 30 menit tanpa permintaan atau maksimal 8 jam.
            </p>
            {status.sessions.map((s) => (
              <div className="flex items-center gap-3 py-4 border-t border-slate-200" key={s.id}>
                <Monitor size={18} className="shrink-0 text-blue-700" />
                <div className="min-w-0 flex-1">
                  <strong>
                    {s.current ? 'Perangkat ini' : 'Sesi lain'} ·{' '}
                    Kata sandi
                  </strong>
                  <div className="text-xs truncate text-slate-500" title={s.device}>
                    {s.device}
                  </div>
                  <div className="text-xs">
                    Aktif {time(s.seen)} · Batas akhir {time(s.expires)}
                  </div>
                </div>
                {!s.current && (
                  <button className={button} onClick={() => revoke(s.id)}>
                    Akhiri sesi
                  </button>
                )}
              </div>
            ))}
          </section>
        </>
      )}
    </div>
  );
}
