# Office Letter System

Kandidat aplikasi **1.0.0-rc.1** untuk administrasi surat multi-tenant.
Nomor versi kontrak OpenAPI tetap 1.0.0. Verifikasi kandidat berlangsung
lokal. Status persetujuan produksi tercatat di [keputusan rilis](ops/release.md).

## Pengembangan lokal

Gunakan Node.js 24, npm dan PostgreSQL 16 khusus pengembangan. Dari akar
proyek, jalankan `npm ci` lalu salin `.env.example` ke `.env` jika belum ada.
Isi SQL_HOST, SQL_DB_NAME, SQL_USER dan SQL_PASSWORD untuk database lokal.
Proses development dapat membuat skema, role dan data contoh. Pastikan
akun memiliki izin pada klaster uji dan tidak menunjuk ke database produksi.

`npm run dev` membaca `.env` bila tersedia. Variabel lingkungan shell yang
sudah terisi memiliki prioritas. Buka http://localhost:3000 bila memakai
PORT bawaan. Gunakan jaringan pengembangan tepercaya karena server
mendengarkan semua antarmuka. Gunakan `npm run lint` untuk pemeriksaan
TypeScript termasuk impor dan parameter tidak terpakai.

| Pengaturan | Lokal | Produksi Compose |
|---|---|---|
| Konfigurasi | .env di checkout lokal | /etc/nosurat/production.env di luar Git, mode 0600 |
| Database | Klaster uji dengan izin inisialisasi | SQL_USER untuk pemilik dan migrasi. Web memakai nosurat_web dengan SQL_WEB_PASSWORD tersendiri |
| Port | PORT 3000 | APP_PORT 8080 di loopback host, diteruskan ke port 3000 container |
| Akses | HTTP lokal dengan data sintetis | APP_URL HTTPS, satu reverse proxy tepercaya dengan TRUST_PROXY_HOPS=1 |
| MFA | MFA_REQUIRE_ADMINS=auto untuk pengembangan | Wajib untuk admin. Pertahankan MFA_ENCRYPTION_KEY yang sama saat upgrade |
| Akun | Demo hanya di pengembangan | Admin awal khusus instalasi baru, tanpa akun demo |

SQL_ADMIN_USER dan SQL_ADMIN_PASSWORD hanya dipakai konfigurasi opsional
Drizzle Kit di src/db. Migrasi produksi berjalan melalui layanan migrate
di Compose. Jangan menyalin kredensial administrator ke layanan web.

## Verifikasi kandidat dengan satu perintah

Siapkan dependensi proyek, Python 3.9+, Docker Compose v2, image lokal
postgres:16-alpine untuk tes, Trivy, GnuPG dan Playwright dengan Chromium
yang cocok. Bila Playwright dipasang terpisah, arahkan NODE_PATH ke
node_modules instalasi tersebut. Jalankan dari checkout Git tepercaya
dengan Docker lokal, tanpa memuat konfigurasi produksi.

```sh
npm run verify:rc
```

Perintah memeriksa identitas versi dan lockfile npm, Git, Compose sintetis,
TypeScript, tes Node dan Python, build Vite, seluruh kelompok E2E, pemulihan
terenkripsi, build kedua image, pembaruan basis advisori Trivy, pemindaian
lockfile serta image, dan uji Compose termasuk restart PostgreSQL.
Langkah yang gagal menghentikan verifikasi dengan kode keluar nonnol.
Jangan lanjutkan rilis bila pemeriksaan gagal.

- Tambahkan `-- --minutes 15` untuk menyertakan [uji beban](ops/performance.md).
- Tambahkan `-- --cached-db` untuk memakai cache Trivy saat pembaruan tidak
  tersedia. Build masih dapat memerlukan jaringan. Ulangi dengan advisori
  terkini sebelum rilis.
- Tes menggunakan database dan volume sementara. Build memperbarui dist
  dan tag lokal nosurat-rc serta nosurat-postgres-rc sesuai versi.
  Jalankan satu verifikasi per versi pada daemon yang sama.
- Tidak ada deploy, push image atau perubahan konfigurasi host dalam
  perintah ini. Jalankan [UAT bisnis](ops/uat.md) secara terpisah.

## Operasi produksi

1. Tinjau [kriteria rilis](ops/release.md) dan [akses tenant](ops/tenancy.md).
2. Siapkan [backup terenkripsi dan kunci](ops/backup-security.md).
   Verifikasi salinan luar host dan [latihan pemulihan](ops/testing.md)
   sebelum migrasi. Untuk pemulihan manual lihat [panduan backup](ops/README.md).
3. Ikuti [persiapan VPS, preflight, deploy dan rollback](ops/production.md).
   Gunakan konfigurasi dan nama proyek Compose yang sama selama upgrade.
4. Periksa [retensi log](ops/audit.md) dan [metrik API](ops/performance.md).
   Jadwal tetap satu backup bulanan dengan tiga generasi, pemeriksaan VPS
   tiap 30 menit tanpa email dan satu rangkuman email harian. Verifikasi
   retensi log tiga bulan juga pada Docker, Nginx, OS dan penerima salinan.

5. Ikuti [panduan fase 39](ops/continuity74.md) untuk pemeriksaan ClamAV, pemantauan dari Mac dan simulasi pemulihan terenkripsi.
