# Cadangan dan uji pemulihan No Surat

`recovery.py` memakai Python 3.9+ dan alat PostgreSQL dengan versi mayor yang sama dengan server. Cakupannya database PostgreSQL dan lampiran lokal. Cadangan memuat informasi rahasia dan hash kata sandi. Gunakan lokasi terenkripsi dengan akses terbatas, di luar repositori. Jangan pulihkan arsip dari sumber yang tidak tepercaya.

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

Skrip memeriksa SHA-256 arsip dan lampiran, membuat database baru, menjalankan pg_restore, lalu membandingkan jumlah baris setiap tabel dan daftar serta isi lampiran. Sesi login dan undangan aktivasi admin tidak dicadangkan. Tabel login_sessions dan admin_invitations harus kosong setelah pemulihan. Terbitkan undangan baru bila perlu. Database dan direktori hasil uji dipertahankan untuk pemeriksaan. Skrip tidak mengganti database aktif, tidak menjadwalkan pencadangan, dan tidak mengalihkan aplikasi ke hasil pemulihan.
