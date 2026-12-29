// In-memory token store (never stored in localStorage per security guidelines)
import { auth } from './firebase.ts';

export const tenantSlug = () => sessionStorage.getItem('surat.tenant') || 'main';
export function selectTenant(value: string) {
  sessionStorage.setItem('surat.tenant', value.trim().toLowerCase() || 'main');
}

const sessionKey = 'surat.session';
let memoryAuthToken: string | null = sessionStorage.getItem(sessionKey);

export async function authHeaders(): Promise<Record<string, string>> {
  const tenant = { 'X-Surat-Tenant': tenantSlug() };
  const token = memoryAuthToken;
  if (!token) return tenant;
  if (token.startsWith('cookie_')) return { ...tenant, 'X-Surat-Session': token };
  if (token.startsWith('session_')) return { ...tenant, Authorization: 'Bearer ' + token };
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user || token !== 'google:' + user.uid) throw new Error('Silakan masuk kembali dengan Google.');
  return { ...tenant, Authorization: 'Bearer ' + await user.getIdToken() };
}
let activeDemoUidOverride: string | null = null;

export function setAuthToken(token: string | null, demoUid?: string | null) {
  memoryAuthToken = token;
  if (token?.startsWith('cookie_') || token?.startsWith('google:')) sessionStorage.setItem(sessionKey, token);
  else sessionStorage.removeItem(sessionKey);
  if (demoUid !== undefined) {
    activeDemoUidOverride = demoUid;
  }
}

export function getAuthToken(): string | null {
  return memoryAuthToken;
}

export async function apiRequest<T = any>(
  url: string,
  options: RequestInit = {}
): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string>),
  };

  if (!(options.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  if (url === '/api/auth/login' || url === '/api/auth/switch-demo') {
    headers['X-Surat-Tenant'] = tenantSlug();
    headers['X-Surat-Client'] = 'browser';
  }
  if (url !== '/api/auth/login') {
    Object.assign(headers, await authHeaders());
  }
  if (activeDemoUidOverride) {
    headers['x-demo-uid'] = activeDemoUidOverride;
  }

  if (!navigator.onLine && options.method && options.method !== 'GET') {
    throw new Error('Anda offline. Tunggu hingga terhubung kembali, lalu coba lagi.');
  }
  let response: Response;
  try {
    response = await fetch(url, { ...options, headers });
  } catch (err) {
    if (options.signal?.aborted) throw err;
    throw new Error(options.method && options.method !== 'GET'
      ? 'Koneksi terputus. Periksa hasil tindakan sebelum mencoba lagi.'
      : 'Tidak dapat memuat data. Periksa koneksi Anda.');
  }

  if (!response.ok) {
    let errMsg = `Permintaan gagal (HTTP ${response.status}). Silakan coba lagi.`;
    try {
      const errData = await response.json();
      if (errData.error) errMsg = errData.error;
    } catch {
      // ignore JSON parse error
    }
    throw new Error(errMsg);
  }

  return response.json();
}
