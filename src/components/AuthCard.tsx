import { AppLogo } from './AppLogo.tsx';
import React, { useRef } from 'react';
import { KeyRound, LogIn, Users } from 'lucide-react';
import { InstallApp } from './InstallApp.tsx';
import './AuthCard.css';

export type AuthMode = 'login' | 'forgot' | 'demo';
const modes = {
  login: {
    label: 'Sign In',
    icon: LogIn,
    title: (
      <>
        Selamat datang
        <br /> kembali.
      </>
    ),
    description: 'Kelola nomor surat, registrasi, dan arsip perusahaan dalam satu tempat.',
  },
  forgot: {
    label: 'Forgot Password',
    icon: KeyRound,
    title: (
      <>
        Forgot
        <br /> your password?
      </>
    ),
    description: 'Use your registered email to regain access to Office Letter System.',
  },
  demo: {
    label: 'Demo',
    icon: Users,
    title: (
      <>
        Jelajahi
        <br /> Office Letter System.
      </>
    ),
    description: 'Pilih peran untuk mencoba alur kerja di perusahaan demo.',
  },
};

type Props = {
  mode: AuthMode;
  onChange: (mode: AuthMode) => void;
  busy: boolean;
  demo?: boolean;
  children: React.ReactNode;
};

export function AuthCard({ mode, onChange, busy, demo, children }: Props) {
  const tabs: AuthMode[] = demo ? ['login', 'forgot', 'demo'] : ['login', 'forgot'];
  const nav = useRef<HTMLDivElement>(null);
  const index = tabs.indexOf(mode);
  function navigate(event: React.KeyboardEvent) {
    const next = {
      ArrowUp: index - 1,
      ArrowLeft: index - 1,
      ArrowDown: index + 1,
      ArrowRight: index + 1,
      Home: 0,
      End: tabs.length - 1,
    }[event.key];
    if (busy || next === undefined) return;
    event.preventDefault();
    const target = (next + tabs.length) % tabs.length;
    nav.current?.querySelectorAll('button')[target].focus();
    onChange(tabs[target]);
  }

  return (
    <main className="auth-page">
      <div className="auth-card">
        <div
          role="tablist"
          aria-label="Akses akun"
          ref={nav}
          className="auth-tabs"
          onKeyDown={navigate}
          style={{ '--count': tabs.length, '--index': index } as React.CSSProperties}
        >
          {tabs.map((key) => {
            const Icon = modes[key].icon;
            return (
              <button
                type="button"
                role="tab"
                key={key}
                id={'auth-' + key}
                disabled={busy}
                aria-selected={mode === key}
                tabIndex={mode === key ? 0 : -1}
                aria-controls="auth-content"
                onClick={() => {
                  if (mode !== key) onChange(key);
                }}
              >
                <Icon size={19} aria-hidden="true" />
                {modes[key].label}
              </button>
            );
          })}
        </div>
        <aside className="auth-hero">
          <div className="flex items-center gap-2.5 text-lg font-semibold tracking-tight">
            <AppLogo className="size-12 sm:size-16" />
            Office Letter System
          </div>
          <div className="auth-copy">
            <h1>{modes[mode].title}</h1>
            <p>{modes[mode].description}</p>
          </div>
          <div className="relative text-blue-100">
            <InstallApp />
          </div>
        </aside>
        <section role="tabpanel" aria-labelledby={'auth-' + mode} id="auth-content" className="auth-form">
          {children}
        </section>
      </div>
    </main>
  );
}
