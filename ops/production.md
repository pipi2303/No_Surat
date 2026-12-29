# Fase 12 — rilis satu VPS

## Persiapan

Gunakan Docker Compose v2, PostgreSQL 16 khusus No Surat, dan satu Nginx pada host. Pertahankan nama proyek Compose serta volume pg_data dan uploads_data saat upgrade. Periksa mount yang ada sebelum menjalankan versi baru. Jangan jalankan dua versi aplikasi pada database yang sama. Hentikan penulisan dan [uji pemulihan cadangan](README.md) sebelum migrasi. Uji pada salinan terpisah dahulu.

Simpan file konfigurasi produksi di luar repo dengan izin 0600. Gunakan .env.example sebagai daftar variabel.

- SQL_USER dan SQL_PASSWORD harus sesuai pemilik database lama. Mengubah file env tidak mengganti sandi PostgreSQL pada volume lama. Migrasi memerlukan izin mengelola role. Gunakan klaster khusus karena role bersifat global.
- Buat SQL_WEB_PASSWORD terpisah dengan `openssl rand -hex 24`. Migrasi menyetel ulang sandi nosurat_web sesuai nilai ini. Aplikasi web hanya menerima sandi akun terbatas.
- Buat MFA_ENCRYPTION_KEY dengan `openssl rand -hex 32` untuk instalasi baru. Pertahankan kunci lama saat upgrade. Cadangkan terpisah secara terenkripsi. Compose mewajibkan MFA untuk admin.
- Pada database baru, isi INITIAL_ADMIN_EMAIL dan INITIAL_ADMIN_PASSWORD unik sepanjang 12–128 karakter. Kosongkan sandi bootstrap setelah admin berhasil masuk dan buat ulang layanan migrasi. Konfigurasi PLATFORM_OWNER_UID mengikuti [panduan tenant](tenancy.md).
- Isi APP_URL dengan origin HTTPS tanpa path. Kosongkan ALLOWED_ORIGINS kecuali ada frontend tambahan yang dipercaya. Atur TRUST_PROXY_HOPS=1 bila Nginx host menimpa X-Forwarded-For. Gunakan 0 untuk koneksi langsung. APP_PORT bawaan 8080 terikat pada loopback. PostgreSQL tidak membuka port host.
- Konfigurasikan pengirim Gmail dengan sandi aplikasi atau penyedia email yang dipilih dan uji reset pada kotak surat uji. Untuk GCS uji izin baca dan tulis secara terpisah.

## Rilis

Jalankan dari direktori proyek yang sama dengan deployment lama. Pastikan file konfigurasi, jaringan dan volume sesuai. Hindari mencetak konfigurasi yang berisi rahasia.

```sh
docker compose --env-file /etc/nosurat/production.env config -q
docker compose --env-file /etc/nosurat/production.env up -d --build
docker compose --env-file /etc/nosurat/production.env ps -a
curl -fsS http://127.0.0.1:8080/api/health
```

Pastikan migrate dan prepare-uploads selesai dengan kode 0 serta postgres dan app sehat. Migrasi menjalankan skema, RLS, indeks, bootstrap dan pemberian izin. Startup web memeriksa versi 10 dan role. Direktori uploads dimiliki UID 1000. Periksa izin baca lampiran lama dan uji unggah serta hapus berkas uji. Health memeriksa database dan akses direktori lokal.

Sesuaikan domain, sertifikat, webroot ACME dan port di nginx.conf sebelum memasang template pada konteks http Nginx host. Setelah sertifikat tersedia, uji dengan `nginx -t` sebelum reload. Verifikasi HTTPS, login admin dengan MFA, akses tenant berbeda, reset email dan pemulihan backup sebelum membuka trafik. Pembatasan API dalam memori berlaku per proses.

Jika migrasi gagal, biarkan trafik ditutup. Periksa status layanan dan log terbatas. Untuk rollback, simpan kondisi terakhir dan pulihkan cadangan sebelum migrasi beserta lampiran, kunci MFA dan konfigurasi versi lama di lingkungan terpisah. Validasi sebelum mengalihkan trafik. Setelah restore tanpa grants, jalankan migrasi versi yang sesuai untuk mengembalikan izin.
