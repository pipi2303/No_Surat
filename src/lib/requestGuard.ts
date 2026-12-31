// One write in flight per endpoint and session in this tab. Server-side
// idempotency is still required for retries, reloads and other tabs.
const pending = new Set<string>();

export async function guardedRequest<T>(
  key: string | null,
  options: RequestInit,
  timeoutMs: number,
  run: (options: RequestInit) => Promise<T>,
): Promise<T> {
  if (key && pending.has(key)) throw new Error('Permintaan ini sedang diproses. Tunggu hingga selesai.');
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (options.signal?.aborted) throw options.signal.reason;
  options.signal?.addEventListener('abort',cancel,{once:true});
  if (key) pending.add(key);
  const timer = setTimeout(cancel,timeoutMs);
  try {
    return await run({...options,signal:controller.signal});
  } catch (err) {
    if (controller.signal.aborted && !options.signal?.aborted) {
      throw new Error(key
        ? 'Waktu tunggu habis. Periksa hasil tindakan sebelum mencoba lagi.'
        : 'Waktu tunggu habis. Periksa koneksi dan coba lagi.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort',cancel);
    if (key) pending.delete(key);
  }
}

// Activation and recovery intentionally omit existing session credentials.
export function publicAuthRequest(url: string, options: RequestInit) {
  return guardedRequest(url, options, 45000, init => fetch(url, init));
}
