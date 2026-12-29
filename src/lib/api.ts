// In-memory token store (never stored in localStorage per security guidelines)
let memoryAuthToken: string | null = null;
let activeDemoUidOverride: string | null = null;

export function setAuthToken(token: string | null, demoUid?: string | null) {
  memoryAuthToken = token;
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

  if (memoryAuthToken) {
    headers['Authorization'] = `Bearer ${memoryAuthToken}`;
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
