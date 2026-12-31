import { publicAuthRequest } from '../lib/requestGuard.ts';
import { Authenticator, RecoveryCodes, type Setup } from './Authenticator.tsx';
import { AuthCard, type AuthMode } from './AuthCard.tsx';
import React, { useState } from 'react';
import { ArrowRight, Eye, EyeOff, Loader2, ShieldCheck } from 'lucide-react';
import { signInWithPopup } from 'firebase/auth';
import { auth, googleAuthProvider } from '../lib/firebase.ts';
import { apiRequest, setAuthToken, tenantSlug, selectTenant } from '../lib/api.ts';
import { DemoAccount, UserProfile } from '../types.ts';

interface LoginViewProps {
  demoAccounts: DemoAccount[];
  companyName: string;
  onAuthenticated: (user: UserProfile, token: string) => void;
}

const ROLE_LABELS: Record<string, string> = {
  SUPER_ADMIN: 'Super Admin',
  ADMIN_GA_HRD: 'Admin HRD & GA',
  STAFF: 'Staff Departemen',
  AUDITOR: 'Auditor / Viewer',
};

export function LoginView({ demoAccounts, companyName, onAuthenticated }: LoginViewProps) {
  const [company, setCompany] = useState(tenantSlug);
  const [google, setGoogle] = useState(false);
  React.useEffect(() => {
    const controller = new AbortController();
    setGoogle(false);
    const timer = setTimeout(async () => {
      try {
        const res = await fetch('/api/auth/google-enabled', {
          headers: { 'X-Surat-Tenant': company.trim() || 'main' },
          signal: controller.signal,
        });
        const data = await res.json();
        if (!controller.signal.aborted) setGoogle(res.ok && data.enabled === true);
      } catch {
        /* The password form remains available. */
      }
    }, 350);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [company]);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [mode, setMode] = useState<AuthMode>('login');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingUid, setLoadingUid] = useState<string | null>(null);

  const hasDemoAccounts = demoAccounts.length > 0;
  const demoPassword = 'Demo123!';
  const handleSelectAccountPreset = (account: DemoAccount) => {
    setCompany('main');
    setEmail(account.email);
    setPassword(demoPassword);
    setError(null);
  };

  type SignedIn = { token: string; user: UserProfile; codes?: string[] };
  type Challenge = { challenge: 'setup' | 'required'; setup?: Setup };
  const [pending, setPending] = useState<Challenge | null>(null);
  const [signed, setSigned] = useState<SignedIn | null>(null);
  const [googleToken, setGoogleToken] = useState('');
  const [code, setCode] = useState('');

  const login = async (account?: DemoAccount, useGoogle = false) => {
    if (loading) return;
    if (account) handleSelectAccountPreset(account);
    setLoading(true);
    setError(null);
    setLoadingUid(account?.uid ?? null);
    try {
      selectTenant(account ? 'main' : company);
      let firebase = googleToken;
      if (useGoogle) {
        try {
          const cred = await signInWithPopup(auth, googleAuthProvider);
          firebase = await cred.user.getIdToken();
        } finally {
          await auth.signOut().catch(() => {});
        }
      }
      const credentials = firebase
        ? { googleToken: firebase }
        : account
          ? { email: account.email, password: demoPassword }
          : { email: email.trim(), password };
      const result = await apiRequest<SignedIn | Challenge>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          ...credentials,
          code: code.trim() || undefined,
          ticket: pending?.setup?.ticket,
        }),
      });
      if ('challenge' in result) {
        setGoogleToken(firebase);
        setPending(result);
        setShowPassword(false);
        return;
      }
      setPending(null);
      setGoogleToken('');
      setPassword('');
      if (result.codes) {
        setSigned(result);
        return;
      }
      await onAuthenticated(result.user, result.token);
    } catch (err: any) {
      setError(err.message || 'Gagal masuk. Silakan coba lagi.');
    } finally {
      setLoading(false);
      setCode('');
      setLoadingUid(null);
    }
  };
  const handleGoogleSignIn = () => login(undefined, true);
  async function finish() {
    if (!signed || loading) return;
    setLoading(true);
    try {
      await onAuthenticated(signed.user, signed.token);
    } catch {
      setSigned(null);
      setError('Silakan masuk kembali dengan Authenticator.');
    } finally {
      setLoading(false);
    }
  }

  function change(next: AuthMode) {
    setPending(null);
    setGoogleToken('');
    setCode('');
    setPassword('');
    setMode(next);
    setError(null);
    setShowPassword(false);
  }

  return (
    <AuthCard mode={mode} busy={loading} onChange={change} demo={hasDemoAccounts}>
      {error && (
        <p role="alert" className="mb-4 rounded-lg bg-red-50 p-3 text-sm text-red-800">
          {error}
        </p>
      )}
      {signed?.codes ? (
        <RecoveryCodes codes={signed.codes} done={finish} label="Sudah disimpan, lanjutkan" />
      ) : pending ? (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            login();
          }}
        >
          <h2 className="font-bold text-lg">{pending.setup ? 'Aktifkan MFA' : 'Verifikasi dua langkah'}</h2>
          {pending.setup ? (
            <Authenticator setup={pending.setup} />
          ) : (
            <p>
              Gunakan kode Authenticator atau satu kode pemulihan. Jika baru memakai kode, tunggu kode
              berikutnya.
            </p>
          )}
          <label>
            Kode verifikasi
            <input
              autoFocus
              required
              autoComplete="one-time-code"
              inputMode={pending.setup ? 'numeric' : 'text'}
              maxLength={32}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              disabled={loading}
            />
          </label>
          <button className="auth-submit" disabled={loading}>
            Verifikasi
          </button>
          <button type="button" disabled={loading} className="text-blue-700" onClick={() => change('login')}>
            Kembali ke login
          </button>
        </form>
      ) : mode === 'forgot' ? (
        <RecoveryForm
          company={company}
          email={email}
          busy={loading}
          setBusy={setLoading}
          back={() => change('login')}
        />
      ) : mode === 'demo' ? (
        <div className="space-y-3">
          <h2 className="font-semibold">Akun demo</h2>
          <p className="text-xs">
            Pilih akun untuk mengisi formulir atau langsung masuk. Kata sandi demo {demoPassword}
          </p>
          {demoAccounts.map((acc) => (
            <div key={acc.uid} className="flex gap-2 items-center bg-slate-50 rounded-lg p-2">
              <button
                disabled={loading}
                className="flex-1 text-left min-w-0"
                onClick={() => {
                  change('login');
                  handleSelectAccountPreset(acc);
                }}
              >
                <span className="text-xs text-blue-700">
                  {ROLE_LABELS[acc.roleCode] || acc.roleCode} · {acc.departmentCode}
                </span>
                <strong className="block">{acc.name}</strong>
                <span className="block truncate text-xs">{acc.email}</span>
              </button>
              <button
                disabled={loading}
                onClick={() => login(acc)}
                className="p-2 text-blue-700 font-semibold"
              >
                {loadingUid === acc.uid ? <Loader2 className="animate-spin" /> : 'Masuk'}
              </button>
            </div>
          ))}
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            login();
          }}
          className="space-y-4"
        >
          <h2 className="font-semibold text-base">{companyName}</h2>
          <label>
            Kode perusahaan
            <input
              value={company}
              onChange={(e) => setCompany(e.target.value)}
              disabled={loading}
              autoCapitalize="none"
              autoComplete="organization"
              placeholder="main"
              maxLength={48}
            />
          </label>
          <label>
            Email Pengguna
            <input
              type="email"
              required
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={loading}
              placeholder="nama@perusahaan.co.id"
            />
          </label>
          <div>
            <div className="flex items-center justify-between">
              <label htmlFor="login-password">Kata Sandi</label>
              <button
                type="button"
                disabled={loading}
                className="text-xs font-semibold text-blue-700 hover:underline"
                onClick={() => change('forgot')}
              >
                Forgot Password?
              </button>
            </div>
            <div className="relative">
              <input
                id="login-password"
                className="auth-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                required
                disabled={loading}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Masukkan kata sandi"
              />
              <button
                type="button"
                disabled={loading}
                className="absolute right-0 inset-y-0 px-3 text-slate-600"
                aria-label={showPassword ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'}
                onClick={() => setShowPassword(!showPassword)}
              >
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </div>
          <button className="auth-submit" disabled={loading}>
            {loading ? 'Memeriksa akun…' : 'Masuk ke Aplikasi'}{' '}
            {loading ? <Loader2 size={18} className="animate-spin" /> : <ArrowRight size={18} />}
          </button>
          {google && (
            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={loading}
              className="flex justify-center items-center gap-2 w-full border border-slate-200 rounded-lg py-3 hover:bg-slate-50 text-xs font-semibold"
            >
              <ShieldCheck size={17} />
              Akun Google Korporat (Single Sign-On)
            </button>
          )}
        </form>
      )}
    </AuthCard>
  );
}

export function ResetPassword({ slug, token }: { slug: string; token: string }) {
  const [busy, setBusy] = useState(false);
  function back() {
    setAuthToken(null);
    selectTenant(slug);
    location.replace('/');
  }
  return (
    <AuthCard mode="forgot" busy={busy} onChange={back}>
      <RecoveryForm company={slug} token={token} busy={busy} setBusy={setBusy} back={back} />
    </AuthCard>
  );
}

function RecoveryForm({
  company,
  email,
  token,
  busy,
  setBusy,
  back,
}: {
  company: string;
  email?: string;
  token?: string;
  busy: boolean;
  setBusy: (value: boolean) => void;
  back: () => void;
}) {
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const data = new FormData(e.currentTarget);
    const slug = token ? company : String(data.get('company')).trim().toLowerCase();
    const password = String(data.get('password') ?? '');
    if (token && password.trim().length < 12)
      return setError('Use at least 12 characters without counting leading or trailing spaces.');
    if (token && password !== data.get('confirm')) return setError('Passwords do not match.');
    setBusy(true);
    setError('');
    try {
      const response = await publicAuthRequest('/api/auth/' + (token ? 'reset-password' : 'forgot-password'), {
        method: 'POST',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json', 'X-Surat-Tenant': slug },
        body: JSON.stringify(token ? { token, password } : { email: data.get('email') }),
      });
      if (response.status === 429) return setError('Too many requests. Try again in a minute.');
      if (response.status === 401) return setError('Check your company code or contact your administrator.');
      if (response.status === 400 && token)
        return setError('This link is invalid or expired. Request a new link from Sign In.');
      if (response.status !== (token ? 204 : 202))
        return setError('Password recovery is unavailable. Please contact your administrator.');
      setDone(true);
    } catch {
      setError('Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div lang="en" className="space-y-4 text-sm text-slate-600">
      {done ? (
        <p role="status">
          {token
            ? 'Password updated. Sign in with your new password.'
            : 'If the account is eligible, you’ll receive a reset link by email. Check your spam folder too. The link expires in 15 minutes.'}
        </p>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <h2 className="text-lg font-semibold text-slate-900">
            {token ? 'Choose a new password' : 'Reset your password'}
          </h2>
          {token ? (
            <>
              <p>Company: {company}</p>
              <label>
                New password
                <input
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  maxLength={128}
                  placeholder="At least 12 characters"
                  required
                  disabled={busy}
                />
              </label>
              <label>
                Confirm password
                <input
                  name="confirm"
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  maxLength={128}
                  required
                  disabled={busy}
                />
              </label>
            </>
          ) : (
            <>
              <p>Enter your company code and work email to receive a one-time reset link.</p>
              <label>
                Company code
                <input
                  name="company"
                  defaultValue={company || 'main'}
                  required
                  pattern="[a-zA-Z0-9][a-zA-Z0-9\-]{0,47}"
                  autoCapitalize="none"
                  disabled={busy}
                />
              </label>
              <label>
                Work email
                <input
                  name="email"
                  type="email"
                  defaultValue={email}
                  maxLength={254}
                  required
                  autoComplete="email"
                  disabled={busy}
                />
              </label>
            </>
          )}
          {error && (
            <p role="alert" className="text-red-700">
              {error}
            </p>
          )}
          <button className="auth-submit" disabled={busy}>
            {busy ? <Loader2 className="animate-spin" /> : token ? 'Update password' : 'Send reset link'}
          </button>
        </form>
      )}
      <button
        type="button"
        disabled={busy}
        className="font-semibold text-blue-700 hover:underline"
        onClick={back}
      >
        Back to Sign In
      </button>
    </div>
  );
}
