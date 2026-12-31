import { guardedRequest } from '../lib/requestGuard.ts';
import React, { useState } from 'react';
import { getAuthToken, selectTenant } from '../lib/api.ts';

export function ActivateAdmin({ slug, token }: { slug: string; token: string }) {
  const [message, setMessage] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const form = new FormData(e.currentTarget);
    const password = String(form.get('password'));
    if (password !== form.get('repeat')) return setMessage('Kedua kata sandi harus sama.');
    setBusy(true);
    setMessage('');
    try {
      const url = '/api/auth/activate-admin';
      const {response, body} = await guardedRequest(url, {
        method: 'POST',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json', 'X-Surat-Tenant': slug },
        body: JSON.stringify({ token, email: form.get('email'), password }),
      }, 45000, async init => {
        const response = await fetch(url, init);
        return {response, body: await response.json()};
      });
      if (!response.ok) return setMessage(body.error);
      if (!getAuthToken()) selectTenant(slug);
      setDone(true);
    } catch {
      setMessage('Koneksi terputus. Periksa apakah akun sudah bisa dipakai sebelum mencoba kembali.');
    } finally {
      setBusy(false);
    }
  }

  const input = 'mt-1 block w-full rounded-lg border border-slate-300 p-3';
  return (
    <main className="min-h-screen bg-slate-950 grid place-items-center p-4">
      <section className="w-full max-w-md rounded-2xl bg-white p-7 space-y-5 text-sm">
        <p className="font-mono text-blue-700">Office Letter System / {slug}</p>
        <h1 className="text-xl font-bold">{done ? 'Akun Super Admin aktif' : 'Aktivasi Super Admin'}</h1>
        {done ? (
          <>
            <p>
              Gunakan kode perusahaan <strong>{slug}</strong> dan kata sandi baru saat masuk.
              {getAuthToken() && ' Keluar dari akun saat ini terlebih dahulu.'}
            </p>
            <a className="block text-blue-700 font-semibold" href="/">
              Buka Office Letter System
            </a>
          </>
        ) : (
          <form className="space-y-4" onSubmit={submit}>
            <label className="block">
              Email penerima undangan
              <input name="email" type="email" autoComplete="username" required className={input} />
            </label>
            <label className="block">
              Kata sandi baru (minimal 12 karakter)
              <input
                name="password"
                type="password"
                autoComplete="new-password"
                minLength={12}
                maxLength={128}
                required
                className={input}
              />
            </label>
            <label className="block">
              Ulangi kata sandi
              <input name="repeat" type="password" autoComplete="new-password" required className={input} />
            </label>
            {message && (
              <p role="alert" className="text-red-700">
                {message}
              </p>
            )}
            <button
              disabled={busy}
              className="w-full bg-blue-700 rounded-lg p-3 font-semibold text-white disabled:opacity-50"
            >
              {busy ? 'Mengaktifkan…' : 'Aktifkan akun'}
            </button>
          </form>
        )}
      </section>
    </main>
  );
}
