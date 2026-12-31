# Cadangan dan uji pemulihan No Surat

`recovery.py` memakai Python 3.9+ dan alat PostgreSQL dengan versi mayor yang sama dengan server. Cakupannya database PostgreSQL dan lampiran lokal. Cadangan memuat informasi rahasia dan hash kata sandi. Gunakan lokasi terenkripsi dengan akses terbatas, di luar repositori. Jangan pulihkan arsip dari sumber yang tidak tepercaya.

Untuk produksi gunakan [backup terenkripsi](backup-security.md). Perintah recovery.py di bawah menghasilkan data sementara yang belum dienkripsi.

## Membuat cadangan lokal

Hentikan penulisan selama pencadangan, termasuk oleh aplikasi lain. PostgreSQL harus tetap berjalan. Atur PGHOST, PGPORT, PGDATABASE dan PGUSER, lalu gunakan autentikasi PostgreSQL yang sudah dikonfigurasi. Direktori tujuan harus baru. Gunakan direktori lampiran yang benar, termasuk bila berasal dari volume Docker.

```sh
python3 ops/recovery.py backup /secure/backups/surat-01 --uploads /path/to/uploads
```

Pada instalasi Docker, tambahkan `--container nosurat_db` untuk memakai alat PostgreSQL di dalam container. Direktori lampiran harus tetap dapat dibaca dari mesin yang menjalankan skrip. Untuk GCS, siapkan dan verifikasi cadangan objek secara terpisah. Skrip menolak mode backup bila GCS_BUCKET terisi.

## Uji pemulihan

Jalankan di lingkungan uji terisolasi dengan izin membuat database. Tentukan PGDATABASE sebagai database pemeliharaan yang sudah ada. Gunakan nama baru diawali `nosurat_check_` dan direktori lampiran baru. Tambahkan opsi container bila sesuai.

```sh
python3 ops/recovery.py verify /secure/backups/surat-01 --database nosurat_check_01 --uploads /secure/restore/attachments-01
```

Skrip memeriksa SHA-256 arsip dan lampiran, membuat database baru, menjalankan pg_restore, lalu membandingkan jumlah baris setiap tabel dan daftar serta isi lampiran. Sesi login, token reset kata sandi, dan undangan aktivasi admin tidak dicadangkan. Tabel login_sessions, password_resets, dan admin_invitations harus kosong setelah pemulihan. Terbitkan undangan baru bila perlu. Database dan direktori hasil uji dipertahankan untuk pemeriksaan. Skrip tidak mengganti database aktif, tidak menjadwalkan pencadangan, dan tidak mengalihkan aplikasi ke hasil pemulihan.

## Pemulihan kata sandi melalui email

Atur variabel berikut di lingkungan server. Simpan kunci di pengelola rahasia atau berkas lokal di luar Git. Jika menjalankan Compose, gunakan berkas yang sama melalui `--env-file` saat membuat ulang layanan aplikasi.

- `APP_URL` berisi origin HTTPS publik aplikasi, misalnya `https://surat.example.org`.
- `RESET_MAIL_PROVIDER=gmail` dan `GMAIL_USER=pinus.admin888@gmail.com` adalah konfigurasi default.
- Aktifkan Verifikasi 2 Langkah dan buat [sandi aplikasi Google](https://support.google.com/accounts/answer/185833?hl=id). Simpan sandi aplikasi khusus No Surat di `GMAIL_APP_PASSWORD`. Jangan gunakan kata sandi utama atau awalan VITE_.
- Untuk pengirim khusus, atur `TENANT_RESET_SMTP` sebagai JSON satu baris dengan kode tenant yang tepat. Contoh untuk berkas lingkungan server menggunakan nilai pengganti.

```dotenv
TENANT_RESET_SMTP='{"beta":{"from":"admin@beta.example","host":"smtp.beta.example","port":587,"password":"REPLACE_WITH_SMTP_SECRET"}}'
```

Alamat pengirim juga digunakan sebagai nama pengguna SMTP. Port 465 memakai TLS langsung dan 587 mewajibkan STARTTLS. Jika host dan port tidak diisi, aplikasi memakai smtp.gmail.com dan 465. Tenant tanpa entri memakai pengirim default. Entri yang salah atau pengiriman yang gagal tidak dialihkan ke akun lain. Hanya pengelola server yang mengatur kredensial. Mengganti email kontak di profil perusahaan tidak mengubah pengirim.

Alternatif pengirim default melalui Resend tetap tersedia dengan `RESET_MAIL_PROVIDER=resend`, `RESET_EMAIL_FROM` dan `RESEND_API_KEY`.

Mulai ulang server. Peringatan konfigurasi saat startup menunjukkan bahwa pemulihan belum tersedia. Pemeriksaan lokal hanya memvalidasi format. Uji pengiriman dengan akun uji milik sendiri dan periksa kotak masuk penerima. Respons HTTP 202 tidak memastikan email sampai. Kegagalan pengiriman dicatat sebagai `Password reset delivery failed` disertai jenis layanan.

Tautan berlaku 15 menit. Permintaan ulang dalam dua menit pertama tidak mengirim email baru. Tautan pengganti membatalkan tautan lama. Reset berhasil mencabut sesi akun pada tenant tersebut. Akun demo, akun nonaktif dan pemilik platform yang ditetapkan melalui PLATFORM_OWNER_UID di tenant main dikecualikan.

### Uji integrasi tanpa pengiriman email

Gunakan PostgreSQL lokal sementara yang kosong dengan nama database `nosurat_reset_test`. Uji membuat skema, peran database dan data contoh. Contoh berikut menggunakan Docker dan port lokal 55439. Tunggu hingga PostgreSQL siap sebelum menjalankan Node.

```sh
docker run --rm -d --name surat-reset-test -p 127.0.0.1:55439:5432 -e POSTGRES_DB=nosurat_reset_test -e POSTGRES_PASSWORD=localqa postgres:16-alpine
docker exec surat-reset-test pg_isready -h 127.0.0.1 -U postgres
SQL_HOST=127.0.0.1 SQL_DB_NAME=nosurat_reset_test SQL_USER=postgres SQL_PASSWORD=localqa PGPORT=55439 node --import tsx tests/resetMail.integration.ts
docker stop surat-reset-test
```

Pesan `Password reset delivery failed resend` berasal dari simulasi penolakan oleh penyedia. Pastikan uji berakhir dengan `Password recovery integration checks passed`.

- [Pengujian E2E lokal](testing.md)

- [Checklist keputusan rilis dan hasil audit lokal](release.md)
