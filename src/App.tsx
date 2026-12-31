import { AppLogo } from './components/AppLogo.tsx';
import { useOverlay } from './lib/useOverlay.ts';
import { ShieldCheck as SecurityIcon } from 'lucide-react';
import { admins, editors, reviewers, roleFeatures, superAdmins } from './lib/roleAccess.ts';
import { FeatureContext, GrantContext } from './lib/featureContext.ts';
/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Building2,
  CheckCircle2,
  FileBarChart2,
  FilePlus2,
  Files,
  FolderKanban,
  Hash,
  History,
  Layers,
  LayoutDashboard,
  LogOut,
  Menu,
  Settings,
  Shield,
  Users,
  X,
} from 'lucide-react';
import { InstallApp, UpdateNotice } from './components/InstallApp.tsx';
import { FormGuard, usePageGuard } from './lib/formGuard.ts';
import { apiRequest, getAuthToken, setAuthToken } from './lib/api.ts';
import {
  CompanySettings,
  DemoAccount,
  Department,
  LetterCategory,
  LetterClassification,
  LetterType,
  NumberingCounter,
  NumberingRule,
  RoleCode,
  UserProfile,
} from './types.ts';
import { LoginView } from './components/LoginView.tsx';
import type { ArchiveFilters } from './components/LettersListView.tsx';
import { LetterDetailModal } from './components/LetterDetailModal.tsx';
import { GlobalSearchBar } from './components/GlobalSearchBar.tsx';

const AccountSecurity = React.lazy(() => import('./components/AccountSecurity.tsx').then(m => ({ default: m.AccountSecurity })));
const PlatformView = React.lazy(() => import('./components/PlatformView.tsx').then(m => ({ default: m.PlatformView })));
const SubscriptionView = React.lazy(() => import('./components/SubscriptionView.tsx').then(m => ({ default: m.SubscriptionView })));
const MasterDataView = React.lazy(() => import('./components/MasterDataView.tsx').then(m => ({ default: m.MasterDataView })));
const ReportsView = React.lazy(() => import('./components/ReportsView.tsx').then(m => ({ default: m.ReportsView })));
const AuditAndSystemView = React.lazy(() => import('./components/AuditAndSystemView.tsx').then(m => ({ default: m.AuditAndSystemView })));
const LetterFormView = React.lazy(() => import('./components/LetterFormView.tsx').then(m => ({ default: m.LetterFormView })));
const LettersListView = React.lazy(() => import('./components/LettersListView.tsx').then(m => ({ default: m.LettersListView })));
const DashboardView = React.lazy(() => import('./components/DashboardView.tsx').then(m => ({ default: m.DashboardView })));

class PageBoundary extends React.Component<React.PropsWithChildren, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }

  render() {
    if (this.state.failed) return (
      <div role="alert" className="rounded-xl bg-white p-6 text-sm">
        Halaman gagal dimuat. Periksa koneksi lalu muat ulang halaman.
        <button type="button" className="ml-3 underline" onClick={() => location.reload()}>Muat ulang</button>
      </div>
    );
    return <React.Suspense fallback={<p role="status">Memuat halaman…</p>}>{this.props.children}</React.Suspense>;
  }
}


type NavPage =
  | 'DASHBOARD'
  | 'LETTERS_ALL'
  | 'LETTERS_OUTGOING'
  | 'LETTERS_INCOMING'
  | 'LETTERS_INTERNAL'
  | 'CREATE_LETTER'
  | 'MASTER_DATA'
  | 'PLATFORM_HOME'
  | 'PLATFORM'
  | 'SUBSCRIPTION'
  | 'REPORTS'
  | 'AUDIT_TRAIL'
  | 'USER_MANAGEMENT'
  | 'SECURITY'
  | 'SETTINGS'
  | 'NOT_FOUND';

const ROLE_LABELS: Record<RoleCode, string> = {
  SUPER_ADMIN: 'Super Admin',
  ADMIN_GA_HRD: 'Admin HRD / GA / Sekretariat',
  STAFF: 'Staff Departemen',
  AUDITOR: 'Viewer / Auditor',
};

export default function App() {
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(null);
  const [demoAccounts, setDemoAccounts] = useState<DemoAccount[]>([]);
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [initializing, setInitializing] = useState<boolean>(true);

  const [loggingOut, setLoggingOut] = useState(false);
  const [startupFailed, setStartupFailed] = useState(false);
  const [slowStartup, setSlowStartup] = useState(false);
  useEffect(() => {
    if (!initializing) {
      setSlowStartup(false);
      return;
    }
    const timer = setTimeout(() => setSlowStartup(true), 2500);
    return () => clearTimeout(timer);
  }, [initializing]);

  // Navigation State
  const [platformFilter, setPlatformFilter] = useState('all');
  const [activePage, setActivePage] = useState<NavPage>('DASHBOARD');
  const [defaultCreateCategory, setDefaultCreateCategory] = useState<LetterCategory>('OUTGOING');
  const [masterSubTab, setMasterSubTab] = useState<
    'DEPARTMENTS' | 'TYPES' | 'CLASSIFICATIONS' | 'RULES' | 'COMPANY'
  >('RULES');
  const [packageSlug, setPackageSlug] = useState('');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [desktop, setDesktop] = useState(() => window.matchMedia('(min-width: 64rem)').matches);
  const drawer = mobileMenuOpen && !desktop && !!currentUser && isAuthenticated;
  const menuRef = useOverlay<HTMLElement>(drawer, () => setMobileMenuOpen(false));
  useEffect(() => {
    const media = window.matchMedia('(min-width: 64rem)');
    const change = () => {
      setDesktop(media.matches);
      setMobileMenuOpen(false);
    };
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);
  useEffect(() => {
    if (!currentUser) setMobileMenuOpen(false);
  }, [currentUser]);

  // Master Data State
  const [departments, setDepartments] = useState<Department[]>([]);
  const [letterTypes, setLetterTypes] = useState<LetterType[]>([]);
  const [classifications, setClassifications] = useState<LetterClassification[]>([]);
  const [numberingRules, setNumberingRules] = useState<NumberingRule[]>([]);
  const [numberingCounters, setNumberingCounters] = useState<NumberingCounter[]>([]);
  const [companySettings, setCompanySettings] = useState<CompanySettings | null>(null);

  // Detail Modal, Global Search & Toast State
  const [selectedLetterId, setSelectedLetterId] = useState<number | null>(null);
  const [globalSearchQuery, setGlobalSearchQuery] = useState<string>('');
  const [archiveNavigation, setArchiveNavigation] = useState<number>(0);
  const guard = usePageGuard();
  const [toast, setToast] = useState<{ message: string; kind: 'success' | 'warning' | 'error' } | null>(null);
  const [dataRevision, setDataRevision] = useState(0);
  const showToast = (message: string, kind: 'success' | 'warning' | 'error' = 'success') => {
    setToast({ message, kind });
  };
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toast.kind === 'success' ? 4500 : 9000);
    return () => clearTimeout(timer);
  }, [toast]);

  const [archiveFilters, setArchiveFilters] = useState<ArchiveFilters>();
  const loadMasterAndProfile = async () => {
    const token = getAuthToken();
    const controller = new AbortController();
    try {
      if (import.meta.env.DEV) {
        void apiRequest<{ accounts: DemoAccount[] }>('/api/auth/demo-accounts')
          .then(data => { if (token === getAuthToken()) setDemoAccounts(data.accounts); })
          .catch(() => { if (token === getAuthToken()) setDemoAccounts([]); });
      }
      if (!token) {
        setIsAuthenticated(false);
        setInitializing(false);
        return;
      }

      const [meRes, masterRes] = await Promise.all([
        apiRequest<{ user: UserProfile }>('/api/auth/me', {signal:controller.signal}),
        apiRequest<{
          departments: Department[];
          letterTypes: LetterType[];
          classifications: LetterClassification[];
          numberingRules: NumberingRule[];
          numberingCounters: NumberingCounter[];
          companySettings: CompanySettings | null;
        }>('/api/master-bundle', {signal:controller.signal}),
      ]);

      if (token !== getAuthToken()) return false;
      setStartupFailed(false);
      if (!isAuthenticated) setActivePage(meRes.user.platformOperator ? 'PLATFORM_HOME' : 'DASHBOARD');
      setCurrentUser(meRes.user);
      setDepartments(masterRes.departments);
      setLetterTypes(masterRes.letterTypes);
      setClassifications(masterRes.classifications);
      setNumberingRules(masterRes.numberingRules);
      setNumberingCounters(masterRes.numberingCounters);
      setCompanySettings(masterRes.companySettings);
      setIsAuthenticated(true);
      return true;
    } catch {
      controller.abort();
      if (token && token === getAuthToken() && !isAuthenticated) setStartupFailed(true);
      if (token === getAuthToken() && isAuthenticated) {
        showToast('Data terbaru gagal dimuat. Muat ulang sebelum melanjutkan.', 'warning');
      }
      return false;
    } finally {
      setInitializing(false);
    }
  };

  useEffect(() => {
    loadMasterAndProfile();
    const expired=()=>{
      setInitializing(false);
      setStartupFailed(false);
      guard.saved();
      setAuthToken(null);
      setSelectedLetterId(null);
      setCurrentUser(null);
      setIsAuthenticated(false);
      setActivePage('DASHBOARD');
      setGlobalSearchQuery('');
      setArchiveFilters(undefined);
      setToast(null);
    };
    window.addEventListener('session-expired',expired);
    return ()=>window.removeEventListener('session-expired',expired);
  }, []);

  const handleInstantRoleSwitch = async (uid: string) => {
    if (!guard.canLeave()) return;
    try {
      const res = await apiRequest<{ token: string; user: UserProfile }>('/api/auth/switch-demo', {
        method: 'POST',
        body: JSON.stringify({ uid }),
      });
      setAuthToken(res.token, null);
      if (!await loadMasterAndProfile()) {
        setAuthToken(null, null);
        setCurrentUser(null);
        setIsAuthenticated(false);
        setSelectedLetterId(null);
        setActivePage('DASHBOARD');
        return;
      }
      guard.saved();
      setSelectedLetterId(null);
      setGlobalSearchQuery('');
      setArchiveNavigation(c => c + 1);
      setActivePage('DASHBOARD');
      setDataRevision(c => c + 1);
      showToast(
        `Sesi beralih ke: ${res.user.name} (${ROLE_LABELS[res.user.roleCode]})`
      );
    } catch (err: any) {
      showToast(err.message || 'Gagal beralih akun role.', 'error');
    }
  };

  const handleLogout = async () => {
    if (loggingOut || !guard.canLeave()) return;
    setLoggingOut(true);
    guard.saved();
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setAuthToken(null, null);
    setStartupFailed(false);
    setSelectedLetterId(null);
    setActivePage('DASHBOARD');
    setCurrentUser(null);
    setCompanySettings(null);
    setGlobalSearchQuery('');
    setArchiveFilters(undefined);
    setToast(null);
    setDepartments([]);
    setLetterTypes([]);
    setClassifications([]);
    setNumberingRules([]);
    setNumberingCounters([]);
    setIsAuthenticated(false);
    setLoggingOut(false);
  };

  if (initializing || loggingOut) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="text-center space-y-2">
          <AppLogo className="size-16 mx-auto" />
          <div className="text-sm font-bold text-slate-900">
            Office Letter System
          </div>
          <div role="status" className="text-sm text-slate-600">
            {loggingOut ? 'Keluar dari aplikasi…' : slowStartup ? 'Koneksi lambat. Masih memuat data perusahaan…' : 'Memuat profil dan data perusahaan…'}
          </div>
        </div>
      </div>
    );
  }

  if (startupFailed && getAuthToken()) {
    return (
      <main className="min-h-screen bg-slate-50 grid place-items-center p-6">
        <section className="max-w-sm rounded-xl border bg-white p-6 shadow-sm">
          <h1 className="font-bold text-slate-900">Data perusahaan belum dimuat</h1>
          <p role="alert" className="my-4 text-sm text-slate-600">
            Periksa koneksi, lalu coba lagi untuk memuat profil dan data perusahaan.
          </p>
          <div className="flex gap-4">
            <button type="button" className="rounded-lg bg-blue-700 px-4 py-2 text-white"
              onClick={() => { setInitializing(true); void loadMasterAndProfile(); }}>Coba lagi</button>
            <button type="button" className="text-blue-700" onClick={handleLogout}>Keluar</button>
          </div>
        </section>
      </main>
    );
  }

  if (!isAuthenticated || !currentUser) {
    return (
      <LoginView
        demoAccounts={demoAccounts}
        companyName="Administrasi Surat Perusahaan"
        onAuthenticated={async (user, token) => {
          setAuthToken(token, null);
          setInitializing(true);
          if (!await loadMasterAndProfile()) return;
          showToast(`Selamat datang kembali, ${user.name}.`);
        }}
      />
    );
  }

  const role = currentUser.roleCode;
  const platformPage = currentUser.platformOperator && ['PLATFORM_HOME','PLATFORM','SUBSCRIPTION'].includes(activePage);
  const grants = currentUser.grants ?? [];
  const features = roleFeatures(role, currentUser.tenant!.features);
  const enabled = grants.includes('report:export') ? features : { ...features, csv:false, excel:false, print:false, json:false };
  const firstCategory = (['OUTGOING','INCOMING','INTERNAL'] as const).find(key => enabled[key]);
  const canCreateLetter = editors.includes(role) && grants.includes('letter:create') && !!firstCategory;
  const canReport = grants.includes('report:view') && currentUser.tenant?.features.reports === true;
  const canViewAudit = grants.includes('audit:view') && currentUser.tenant?.features.auditTrail === true && reviewers.includes(role);
  const canManageUsers = admins.includes(role) && grants.includes('user:view');

  const navigateTo = (page: NavPage, query = '', saved = false, filters?: ArchiveFilters) => {
    if (!saved && !guard.canLeave()) return false;
    guard.saved();
    if (page === 'SUBSCRIPTION' || page === 'PLATFORM' || page === 'PLATFORM_HOME') setToast(null);
    if (page !== 'SUBSCRIPTION') setPackageSlug('');
    setArchiveFilters(filters);
    setGlobalSearchQuery(query);
    setArchiveNavigation(c => c + 1);
    setActivePage(page);
    requestAnimationFrame(() => {
      window.scrollTo(0, 0);
      document.getElementById('workspace')?.focus({preventScroll:true});
    });
    setMobileMenuOpen(false);
    return true;
  };

  const openMaster = (tab: typeof masterSubTab) => {
    if (activePage === 'MASTER_DATA' && masterSubTab === tab) {
      setMobileMenuOpen(false);
      return;
    }
    if (navigateTo('MASTER_DATA')) setMasterSubTab(tab);
  };

  return (
    <GrantContext.Provider value={grants}><FeatureContext.Provider value={enabled}>
    <div className="min-h-screen bg-slate-50 flex flex-col lg:flex-row text-slate-900">
      {/* Toast Notification */}
      {toast && (
        <div role={toast.kind === 'success' ? 'status' : 'alert'} className="fixed bottom-5 left-4 sm:left-auto right-4 z-[60] max-w-md break-words bg-slate-900 text-white px-4 py-3 rounded-xl shadow-lg border border-slate-700 flex items-center gap-3 text-xs font-medium no-print">
          {toast.kind === 'success' ? <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            : <AlertTriangle className={toast.kind === 'error' ? 'w-4 text-red-400' : 'w-4 text-amber-400'} />}
          <span className="flex-1">{toast.message}</span>
          <button
            type="button"
            aria-label="Tutup pemberitahuan"
            onClick={() => setToast(null)}
            className="text-slate-400 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Left Sidebar Navigation (268px Desktop, Drawer on Mobile) */}
      {drawer && <div aria-hidden="true" className="fixed inset-0 z-30 bg-slate-950/50 no-print"
        onClick={() => setMobileMenuOpen(false)} />}
      <aside id="navigation" ref={menuRef} tabIndex={-1} aria-label="Navigasi utama"
        role={drawer ? 'dialog' : undefined} aria-modal={drawer || undefined}
        inert={selectedLetterId !== null || (!desktop && !drawer)}
        className={`fixed inset-y-0 left-0 z-40 w-[min(288px,90vw)] lg:w-[268px] shrink-0 bg-slate-900 text-slate-300 flex flex-col justify-between transition-transform duration-200 lg:sticky lg:top-0 lg:h-dvh lg:translate-x-0 no-print ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="p-4 space-y-6 overflow-y-auto overscroll-contain">
          {/* Brand Lockup */}
          <div className="flex items-center justify-between px-2 pt-1">
            <div className="flex items-center gap-2.5 min-w-0">
              <AppLogo className="size-11" />
              <div className="min-w-0">
                <div className="text-sm font-bold text-white truncate">
                  Office Letter System
                </div>
                <div className="text-[11px] text-slate-400 truncate">
                  {companySettings?.companyCode || 'NTM'} · Administrasi Korporat
                </div>
              </div>
            </div>
            <button
              type="button"
              aria-label="Tutup menu" data-dismiss
              onClick={() => setMobileMenuOpen(false)}
              className="lg:hidden p-1 text-slate-400 hover:text-white"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Primary Navigation Menu (Role-Based) */}
          <nav aria-label="Menu aplikasi" className="space-y-5 text-xs">
            {currentUser.platformOperator && (
              <div className="space-y-1">
                <div className="px-2.5 text-[10px] font-semibold tracking-wider text-blue-300 uppercase mb-1.5">Platform Owner</div>
                {([
                  ['PLATFORM_HOME', 'Dashboard Multi-Tenant', LayoutDashboard],
                  ['PLATFORM', 'Kelola Perusahaan', Building2],
                  ['SUBSCRIPTION', 'Paket & Fitur', Settings],
                ] as const).map(([page, label, Icon]) => (
                  <button key={page} type="button" aria-current={activePage === page ? 'page' : undefined}
                    onClick={() => { if (navigateTo(page)) setPlatformFilter('all'); }}
                    className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg font-medium cursor-pointer ${activePage === page ? 'bg-blue-700 text-white' : 'text-slate-300 hover:bg-slate-800 hover:text-white'}`}>
                    <Icon className="w-4 h-4 shrink-0" />{label}
                  </button>
                ))}
              </div>
            )}
            {/* Dashboard & Registrasi */}
            <div className="space-y-1">
              <div className="px-2.5 text-[10px] font-semibold tracking-wider text-slate-400 uppercase mb-1.5">
                {currentUser.platformOperator ? 'Administrasi Surat' : 'Utama'}
              </div>
              <button aria-current={activePage === 'DASHBOARD' ? 'page' : undefined}
                type="button"
                onClick={() => navigateTo('DASHBOARD')}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg font-medium transition-colors cursor-pointer ${
                  activePage === 'DASHBOARD'
                    ? 'bg-blue-700 text-white font-semibold'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <LayoutDashboard className="w-4 h-4 shrink-0" />
                <span>{currentUser.platformOperator ? 'Dashboard Surat' : 'Dashboard Eksekutif'}</span>
              </button>

              {canCreateLetter && (
                <button aria-current={activePage === 'CREATE_LETTER' ? 'page' : undefined}
                  type="button"
                  onClick={() => {
                    setDefaultCreateCategory(firstCategory!);
                    navigateTo('CREATE_LETTER');
                  }}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg font-medium transition-colors cursor-pointer ${
                    activePage === 'CREATE_LETTER'
                      ? 'bg-blue-700 text-white font-semibold'
                      : 'text-blue-300 hover:bg-slate-800 hover:text-white'
                  }`}
                >
                  <FilePlus2 className="w-4 h-4 shrink-0" />
                  <span>Buat / Registrasi Surat</span>
                </button>
              )}
            </div>

            {/* Manajemen Surat */}
            <div className="space-y-1">
              <div className="px-2.5 text-[10px] font-semibold tracking-wider text-slate-400 uppercase mb-1.5">
                Manajemen Surat
              </div>
              <button aria-current={activePage === 'LETTERS_ALL' ? 'page' : undefined}
                type="button"
                onClick={() => navigateTo('LETTERS_ALL')}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg font-medium transition-colors cursor-pointer ${
                  activePage === 'LETTERS_ALL'
                    ? 'bg-blue-700 text-white font-semibold'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <Files className="w-4 h-4 shrink-0" />
                <span>Semua Arsip Surat</span>
              </button>

              <button aria-current={activePage === 'LETTERS_OUTGOING' ? 'page' : undefined}
                type="button"
                onClick={() => navigateTo('LETTERS_OUTGOING')}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg font-medium transition-colors cursor-pointer ${
                  activePage === 'LETTERS_OUTGOING'
                    ? 'bg-blue-700 text-white font-semibold'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <ArrowUpRight className="w-4 h-4 shrink-0" />
                <span>Surat Keluar</span>
              </button>

              <button aria-current={activePage === 'LETTERS_INCOMING' ? 'page' : undefined}
                type="button"
                onClick={() => navigateTo('LETTERS_INCOMING')}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg font-medium transition-colors cursor-pointer ${
                  activePage === 'LETTERS_INCOMING'
                    ? 'bg-blue-700 text-white font-semibold'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <ArrowDownLeft className="w-4 h-4 shrink-0" />
                <span>Surat Masuk</span>
              </button>

              <button aria-current={activePage === 'LETTERS_INTERNAL' ? 'page' : undefined}
                type="button"
                onClick={() => navigateTo('LETTERS_INTERNAL')}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg font-medium transition-colors cursor-pointer ${
                  activePage === 'LETTERS_INTERNAL'
                    ? 'bg-blue-700 text-white font-semibold'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <FolderKanban className="w-4 h-4 shrink-0" />
                <span>Surat Internal</span>
              </button>
            </div>

            {/* Master Data */}
            <div className="space-y-1">
              <div className="px-2.5 text-[10px] font-semibold tracking-wider text-slate-400 uppercase mb-1.5">
                Master Data & Penomoran
              </div>
              {[
                { sub: 'RULES', label: 'Aturan Penomoran', icon: Hash },
                { sub: 'DEPARTMENTS', label: 'Departemen', icon: Building2 },
                { sub: 'TYPES', label: 'Jenis Surat', icon: Layers },
                { sub: 'CLASSIFICATIONS', label: 'Klasifikasi Surat', icon: Shield },
                { sub: 'COMPANY', label: 'Identitas Perusahaan', icon: Settings },
              ].map((m) => {
                const Icon = m.icon;
                const active = activePage === 'MASTER_DATA' && masterSubTab === m.sub;
                return (
                  <button
                    key={m.sub} aria-current={active ? 'page' : undefined}
                    type="button"
                    onClick={() => {
                      openMaster(m.sub as typeof masterSubTab);
                    }}
                    className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg font-medium transition-colors cursor-pointer ${
                      active
                        ? 'bg-blue-700 text-white font-semibold'
                        : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{m.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Laporan, Audit, Pengguna, Pengaturan */}
            <div className="space-y-1">
              <div className="px-2.5 text-[10px] font-semibold tracking-wider text-slate-400 uppercase mb-1.5">
                Tata Kelola & Sistem
              </div>
              {canReport && <button aria-current={activePage === 'REPORTS' ? 'page' : undefined}
                type="button"
                onClick={() => navigateTo('REPORTS')}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg font-medium transition-colors cursor-pointer ${
                  activePage === 'REPORTS'
                    ? 'bg-blue-700 text-white font-semibold'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <FileBarChart2 className="w-4 h-4 shrink-0" />
                <span>Laporan Surat</span>
              </button>}

              {canViewAudit && (
                <button aria-current={activePage === 'AUDIT_TRAIL' ? 'page' : undefined}
                  type="button"
                  onClick={() => navigateTo('AUDIT_TRAIL')}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg font-medium transition-colors cursor-pointer ${
                    activePage === 'AUDIT_TRAIL'
                      ? 'bg-blue-700 text-white font-semibold'
                      : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                  }`}
                >
                  <History className="w-4 h-4 shrink-0" />
                  <span>Audit Trail</span>
                </button>
              )}

              {role === 'SUPER_ADMIN' && !currentUser.platformOperator && (
                <button aria-current={activePage === 'SUBSCRIPTION' ? 'page' : undefined} type="button" onClick={() => navigateTo('SUBSCRIPTION')}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg font-medium cursor-pointer ${activePage === 'SUBSCRIPTION' ? 'bg-blue-700 text-white' : 'text-slate-300 hover:bg-slate-800'}`}>
                  <Settings className="w-4 h-4" /> Paket & Fitur
                </button>
              )}

              {canManageUsers && (
                <button aria-current={activePage === 'USER_MANAGEMENT' ? 'page' : undefined}
                  type="button"
                  onClick={() => navigateTo('USER_MANAGEMENT')}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg font-medium transition-colors cursor-pointer ${
                    activePage === 'USER_MANAGEMENT'
                      ? 'bg-blue-700 text-white font-semibold'
                      : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                  }`}
                >
                  <Users className="w-4 h-4 shrink-0" />
                  <span>Manajemen Pengguna</span>
                </button>
              )}

              {superAdmins.includes(role) && <button aria-current={activePage === 'SETTINGS' ? 'page' : undefined}
                type="button"
                onClick={() => navigateTo('SETTINGS')}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg font-medium transition-colors cursor-pointer ${
                  activePage === 'SETTINGS'
                    ? 'bg-blue-700 text-white font-semibold'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <Settings className="w-4 h-4 shrink-0" />
                <span>Pengaturan & Uji Sistem</span>
              </button>}
            </div>
          </nav>
        </div>

        {/* Logout & User Footer */}
        <div className="p-4 border-t border-slate-800 bg-slate-950/50 space-y-3">
          <div className="text-xs">
            <div className="font-semibold text-white truncate">{currentUser.name}</div>
            <div className="text-[11px] font-mono text-blue-400">
              {currentUser.customRoleName || ROLE_LABELS[currentUser.roleCode]}
            </div>
          </div>

          <button type="button" aria-current={activePage==='SECURITY'?'page':undefined}
            className="flex items-center justify-center w-full gap-2 text-sm text-blue-100 hover:text-white"
            onClick={()=>navigateTo('SECURITY')}><SecurityIcon size={16}/>Keamanan Akun</button>
          <div className="text-blue-200"><InstallApp /></div>
          <button
            type="button"
            onClick={handleLogout}
            className="w-full flex items-center justify-center gap-2 py-2 px-3 bg-slate-800 hover:bg-red-600/90 text-slate-200 hover:text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Keluar (Logout)</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div inert={selectedLetterId !== null || drawer} className="flex-1 flex flex-col min-w-0">
        {/* Top Enterprise Header */}
        <header className="bg-white border-b border-slate-200 px-4 sm:px-6 py-3 flex flex-wrap lg:flex-nowrap items-center justify-between gap-3 sm:gap-4 no-print">
          <div className="flex items-center gap-3 min-w-0 flex-1 lg:max-w-[36%]">
            <button
              type="button"
              aria-label="Buka menu" aria-controls="navigation" aria-expanded={drawer}
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden shrink-0 p-2.5 text-slate-600 hover:text-slate-900 rounded-lg border border-slate-200"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-bold text-slate-900 truncate">
                {platformPage ? 'Office Letter System' : companySettings?.companyName || 'Pinus Teknologi Dashboard'}
              </h1>
              <p className="text-[11px] text-slate-500 truncate hidden xl:block">
                {platformPage ? 'Platform Owner · Pengelolaan tenant' : 'Office Letter System · Direktori Penomoran & Arsip Resmi'}
              </p>
            </div>
          </div>

          {/* Center Zone: Global Search Bar Across All Categories */}
          {!platformPage && (
          <div className="order-3 lg:order-2 min-w-0 w-full lg:w-auto lg:flex-1 flex justify-center">
            <GlobalSearchBar
              key={archiveNavigation}
              onSelectLetter={(id) => setSelectedLetterId(id)}
              onViewAllResults={(query, category) => {
                const pages = {
                  ALL: 'LETTERS_ALL', OUTGOING: 'LETTERS_OUTGOING',
                  INCOMING: 'LETTERS_INCOMING', INTERNAL: 'LETTERS_INTERNAL',
                } as const;
                navigateTo(pages[category], query);
              }}
            />
          </div>
          )}

          {/* Right Zone: Instant Role Switcher & Primary Action */}
          <div className="order-2 lg:order-3 flex items-center gap-3 shrink-0">
            {demoAccounts.length > 0 && <div className="hidden sm:flex min-w-0 items-center gap-2 bg-slate-100 border border-slate-200 rounded-lg px-2.5 py-1">
              <span className="text-[11px] font-medium text-slate-500">Simulasi Role:</span>
              <select
                value={currentUser.uid}
                onChange={(e) => handleInstantRoleSwitch(e.target.value)}
                aria-label="Simulasi role" className="max-w-32 xl:max-w-48 text-xs font-semibold text-slate-900 bg-transparent cursor-pointer"
              >
                {demoAccounts.map((acc) => (
                  <option key={acc.uid} value={acc.uid}>
                    {acc.name} — [{acc.roleCode}]
                  </option>
                ))}
              </select>
            </div>}

            {!platformPage && canCreateLetter && (
              <button
                type="button"
                onClick={() => {
                  setDefaultCreateCategory(firstCategory!);
                  navigateTo('CREATE_LETTER');
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <FilePlus2 className="w-3.5 h-3.5" />
                <span>Buat Surat</span>
              </button>
            )}
          </div>
        </header>

        {/* Main Workspace Viewport */}
        <FormGuard.Provider value={guard}>
        <UpdateNotice approve={() => {
          if (!guard.canLeave()) return false;
          guard.saved();
          return true;
        }} />
        <main id="workspace" tabIndex={-1} className="outline-none flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto">
          <PageBoundary key={activePage}>
          {activePage === 'SECURITY' && <AccountSecurity demo={currentUser.isDemo} />}
          {activePage === 'DASHBOARD' && (
            <DashboardView
              canViewAudit={canViewAudit && admins.includes(role)}
              canCreate={canCreateLetter}
              dataRevision={dataRevision}
              departments={departments}
              onSelectLetter={(id) => setSelectedLetterId(id)}
              onNavigateCreate={(cat) => {
                setDefaultCreateCategory(cat && enabled[cat] ? cat : firstCategory!);
                navigateTo('CREATE_LETTER');
              }}
              onNavigateCategory={(cat, filters) => navigateTo(`LETTERS_${cat}`, '', false, filters)}
            />
          )}

          {(activePage === 'LETTERS_ALL' ||
            activePage === 'LETTERS_OUTGOING' ||
            activePage === 'LETTERS_INCOMING' ||
            activePage === 'LETTERS_INTERNAL') && (
            <LettersListView
              initial={archiveFilters}
              fixedCategory={
                activePage === 'LETTERS_OUTGOING'
                  ? 'OUTGOING'
                  : activePage === 'LETTERS_INCOMING'
                  ? 'INCOMING'
                  : activePage === 'LETTERS_INTERNAL'
                  ? 'INTERNAL'
                  : 'ALL'
              }
              externalSearchQuery={globalSearchQuery}
              key={archiveNavigation}
              dataRevision={dataRevision}
              departments={departments}
              letterTypes={letterTypes}
              classifications={classifications}
              userRole={role}
              onSelectLetter={(id) => setSelectedLetterId(id)}
              onNavigateCreate={(cat) => {
                setDefaultCreateCategory(cat && enabled[cat] ? cat : firstCategory!);
                navigateTo('CREATE_LETTER');
              }}
            />
          )}

          {activePage === 'CREATE_LETTER' && canCreateLetter && (
            <LetterFormView key={archiveNavigation}
              defaultCategory={defaultCreateCategory}
              departments={departments}
              letterTypes={letterTypes}
              classifications={classifications}
              numberingRules={numberingRules}
              userDepartmentId={currentUser.departmentId}
              onSuccess={(created, msg, warning) => {
                showToast(msg, warning ? 'warning' : 'success');
                loadMasterAndProfile();
                setSelectedLetterId(created.id);
                navigateTo(
                  created.category === 'OUTGOING'
                    ? 'LETTERS_OUTGOING'
                    : created.category === 'INCOMING'
                    ? 'LETTERS_INCOMING'
                    : 'LETTERS_INTERNAL', '', true
                );
              }}
              onCancel={() => navigateTo('LETTERS_ALL')}
            />
          )}

          {activePage === 'MASTER_DATA' && (
            <MasterDataView key={masterSubTab}
              activeSubTab={masterSubTab}
              onChangeSubTab={openMaster}
              departments={departments}
              letterTypes={letterTypes}
              classifications={classifications}
              numberingRules={numberingRules}
              numberingCounters={numberingCounters}
              companySettings={companySettings}
              userRole={role}
              onRefreshMaster={(msg) => {
                guard.saved();
                loadMasterAndProfile();
                if (msg) showToast(msg);
              }}
            />
          )}

          {currentUser.platformOperator && (activePage === 'PLATFORM' || activePage === 'PLATFORM_HOME') && (
            <PlatformView key={archiveNavigation} dashboard={activePage === 'PLATFORM_HOME'}
              initialFilter={platformFilter}
              onFilter={filter => { if (navigateTo('PLATFORM')) setPlatformFilter(filter); }}
              onPackage={slug => {
              if (navigateTo('SUBSCRIPTION')) setPackageSlug(slug);
            }} onUsers={() => navigateTo('USER_MANAGEMENT')} />
          )}

          {role === 'SUPER_ADMIN' && activePage === 'SUBSCRIPTION' && (
            <SubscriptionView initialSlug={currentUser.platformOperator ? packageSlug : ''} onSaved={loadMasterAndProfile} />
          )}

          {canReport && activePage === 'REPORTS' && (
            <ReportsView
              dataRevision={dataRevision}
              departments={departments}
              letterTypes={letterTypes}
              companySettings={companySettings}
              onSelectLetter={(id) => setSelectedLetterId(id)}
            />
          )}

          {canViewAudit && activePage === 'AUDIT_TRAIL' && (
            <AuditAndSystemView
              mode="AUDIT"
              departments={departments}
              userRole={role}
              onToast={showToast}
            />
          )}

          {canManageUsers && activePage === 'USER_MANAGEMENT' && (
            <AuditAndSystemView key={archiveNavigation}
              mode="USERS"
              departments={departments}
              userRole={role}
              onToast={showToast}
            />
          )}

          {superAdmins.includes(role) && activePage === 'SETTINGS' && (
            <AuditAndSystemView
              mode="SETTINGS"
              departments={departments}
              userRole={role}
              onToast={showToast}
            />
          )}

          {activePage === 'NOT_FOUND' && (
            <div className="bg-white border border-slate-200 rounded-xl p-12 text-center space-y-3">
              <div className="text-2xl font-mono font-bold text-slate-900">404</div>
              <div className="text-base font-bold text-slate-800">Halaman Tidak Ditemukan</div>
              <p className="text-xs text-slate-500">
                Halaman yang Anda tuju tidak tersedia atau Anda tidak memiliki akses.
              </p>
              <button
                type="button"
                onClick={() => navigateTo('DASHBOARD')}
                className="px-4 py-2 bg-blue-700 text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                Kembali ke Dashboard
              </button>
            </div>
          )}
          </PageBoundary>
        </main>
        </FormGuard.Provider>
      </div>

      {/* Letter Detail, Print & Archive Modal */}
      {selectedLetterId !== null && (
        <LetterDetailModal
          letterId={selectedLetterId}
          userRole={role}
          companySettings={companySettings}
          onClose={() => setSelectedLetterId(null)}
          onUpdated={(msg, warning) => {
            showToast(msg, warning ? 'warning' : 'success');
            loadMasterAndProfile();
            setDataRevision((c) => c + 1);
          }}
        />
      )}
    </div>
    </FeatureContext.Provider></GrantContext.Provider>
  );
}
