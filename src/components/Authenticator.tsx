import { QRCodeSVG } from 'qrcode.react';

export type Setup = { uri: string; secret: string; ticket: string };
export function Authenticator({ setup }: { setup: Setup }) {
  return (
    <div className="space-y-3 text-sm text-slate-700">
      <p>Pindai QR ini dengan aplikasi Authenticator. Masukkan kode 6 digit dalam 10 menit.</p>
      <div className="mx-auto w-fit bg-white p-2">
        <QRCodeSVG value={setup.uri} size={168} marginSize={4} />
      </div>
      <details>
        <summary className="cursor-pointer text-blue-700 text-xs">Gunakan kunci manual</summary>
        <code className="break-all select-all">{setup.secret}</code>
      </details>
    </div>
  );
}

export function RecoveryCodes({ codes, done, label }: { codes: string[]; done: () => void; label: string }) {
  return (
    <div className="space-y-4">
      <h2 className="text-lg font-bold">Simpan kode pemulihan</h2>
      <p className="text-sm">
        Simpan di tempat aman yang terpisah dari ponsel. Setiap kode berlaku sekali dan hanya ditampilkan
        sekarang.
      </p>
      <pre className="select-all rounded-lg bg-slate-100 p-3 text-center text-xs leading-6">
        {codes.join('\n')}
      </pre>
      <button type="button" className="w-full text-sm bg-blue-700 text-white rounded-lg py-3" onClick={done}>
        {label}
      </button>
    </div>
  );
}
