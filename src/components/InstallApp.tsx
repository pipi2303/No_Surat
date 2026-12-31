import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';

interface InstallEvent extends Event {
  prompt(): Promise<void>;
}

let waiting: ServiceWorker | null = null;
const updateEvent = 'nosurat:update';
let pending: InstallEvent | null = null;
const changed = 'nosurat:installability';
const standalone = window.matchMedia('(display-mode: standalone)');
const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

if (import.meta.env.PROD && window.isSecureContext && 'serviceWorker' in navigator) {
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    pending = event as InstallEvent;
    window.dispatchEvent(new Event(changed));
  });
  window.addEventListener('appinstalled', () => {
    pending = null;
    window.dispatchEvent(new Event(changed));
  });
  navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
    .then(reg => {
      const inspect = () => {
        if (reg.waiting && navigator.serviceWorker.controller) {
          waiting = reg.waiting;
          window.dispatchEvent(new Event(updateEvent));
        }
      };
      const watch = () => reg.installing?.addEventListener('statechange', inspect);
      inspect();
      watch();
      reg.addEventListener('updatefound', watch);
    })
    .catch(error => console.warn('Pendaftaran PWA gagal', error));
}

export function InstallApp({ appName = 'No Surat' }: { appName?: string }) {
  const [install, setInstall] = useState(pending);
  const [guide, setGuide] = useState(false);
  const [installed, setInstalled] = useState(standalone.matches);
  useEffect(() => {
    const update = () => {
      setInstall(pending);
      setInstalled(standalone.matches);
    };
    update();
    window.addEventListener(changed, update);
    standalone.addEventListener('change', update);
    return () => {
      window.removeEventListener(changed, update);
      standalone.removeEventListener('change', update);
    };
  }, []);
  if (!import.meta.env.PROD || !window.isSecureContext || installed) return null;
  if (!install && !ios) {
    return guide ? <p role="alert" className="text-xs">Pemasangan gagal. Coba lagi melalui menu browser.</p> : null;
  }
  return (
    <div className="text-xs">
      <button type="button" className="flex items-center justify-center w-full py-2 gap-2 rounded-lg border border-blue-400/60 hover:bg-blue-400/10 font-semibold cursor-pointer"
        onClick={async () => {
          if (!install) return setGuide(open => !open);
          pending = null;
          setInstall(null);
          try { await install.prompt(); }
          catch { setGuide(true); }
        }}>
        <Download className="w-4 h-4" /> Pasang {appName}
      </button>
      {guide && <p className="mt-2">Buka {appName} di Safari, ketuk Bagikan, lalu pilih Tambahkan ke Layar Utama.</p>}
    </div>
  );
}

export function ConnectionNotice() {
  const [offline, setOffline] = useState(!navigator.onLine);
  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return offline ? (
    <div role="alert" className="fixed inset-x-0 top-0 z-[70] bg-amber-100 text-amber-950 px-4 py-2 text-xs text-center no-print pointer-events-none">
      Anda offline. Biarkan formulir terbuka dan tunggu koneksi kembali sebelum menyimpan.
    </div>
  ) : null;
}

export function UpdateNotice({ approve }: { approve: () => boolean }) {
  const [worker, setWorker] = useState(waiting);
  useEffect(() => {
    const update = () => setWorker(waiting);
    window.addEventListener(updateEvent, update);
    return () => window.removeEventListener(updateEvent, update);
  }, []);
  if (!worker) return null;
  return <button type="button" className="no-print bg-blue-800 text-white text-xs p-3" onClick={() => {
    if (!navigator.onLine || !approve()) return;
    if (worker.state === 'activated') return window.location.reload();
    navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true });
    worker.postMessage('ACTIVATE_UPDATE');
  }}>Versi baru tersedia · Perbarui dan muat ulang</button>;
}
