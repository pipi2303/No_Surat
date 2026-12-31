# Fase 12 — rilis satu VPS

Gunakan [checklist keputusan rilis](release.md) untuk mencatat hasil tiap lingkungan.

## Persiapan

Gunakan Docker Compose v2, PostgreSQL 16 khusus No Surat, dan satu Nginx pada host. Pertahankan nama proyek Compose serta volume pg_data dan uploads_data saat upgrade. Periksa mount yang ada sebelum menjalankan versi baru. Jangan jalankan dua versi aplikasi pada database yang sama. Hentikan penulisan dan [uji pemulihan cadangan](README.md) sebelum migrasi. Uji pada salinan terpisah dahulu.

Simpan file konfigurasi produksi di luar repo dengan izin 0600. Gunakan .env.example sebagai daftar variabel.

- SQL_USER dan SQL_PASSWORD harus sesuai pemilik database lama. Pemeriksaan rilis menetapkan minimum 24 karakter untuk kedua sandi database. Mengubah file env tidak mengganti sandi PostgreSQL pada volume lama. Migrasi memerlukan izin mengelola role. Gunakan klaster khusus karena role bersifat global.
- Buat SQL_WEB_PASSWORD terpisah dengan `openssl rand -hex 24`. Migrasi menyetel ulang sandi nosurat_web sesuai nilai ini. Aplikasi web hanya menerima sandi akun terbatas.
- Buat MFA_ENCRYPTION_KEY dengan `openssl rand -hex 32` untuk instalasi baru. Pertahankan kunci lama saat upgrade. Cadangkan terpisah secara terenkripsi. Compose mewajibkan MFA untuk admin.
- Pada database baru, isi INITIAL_ADMIN_EMAIL dan INITIAL_ADMIN_PASSWORD unik sepanjang 12–128 karakter. Kosongkan sandi bootstrap setelah admin berhasil masuk dan buat ulang layanan migrasi. Konfigurasi PLATFORM_OWNER_UID mengikuti [panduan tenant](tenancy.md).
- Isi APP_URL dengan origin HTTPS tanpa path. Kosongkan ALLOWED_ORIGINS kecuali ada frontend tambahan yang dipercaya. Atur TRUST_PROXY_HOPS=1 bila Nginx host menimpa X-Forwarded-For. Gunakan 0 untuk koneksi langsung. APP_PORT bawaan 8080 terikat pada loopback. PostgreSQL tidak membuka port host.
- Konfigurasikan pengirim Gmail dengan sandi aplikasi atau penyedia email yang dipilih dan uji reset pada kotak surat uji. Untuk GCS uji izin baca dan tulis secara terpisah.

## Fase 14 — pemeriksaan sebelum rilis

Jalankan pada host tujuan dengan file privat di luar Git. Untuk instalasi pertama tambahkan --fresh. Gunakan lingkungan shell yang bersih saat deploy agar nilai ekspor lama tidak menggantikan isi file. Konfigurasi ini memakai satu domain dan port 8080.

```sh
python3 ops/preflight.py --env-file /etc/nosurat/production.env --backup-root /mnt/nosurat-backups --offsite /mnt/nosurat-offsite --backup-key /etc/nosurat/backup.key
```

Hentikan rilis bila pemeriksaan gagal. Periksa bahwa mount benar-benar menuju penyimpanan eksternal terenkripsi. Cron memerlukan utilitas mountpoint dan titik mount langsung dengan izin privat. Skrip memeriksa konfigurasi lokal, bukan kesehatan atau integritas VPS.

- Pastikan akses konsol pemulihan tersedia dan cocokkan fingerprint SSH dengan catatan tepercaya. Pertahankan sesi aktif sampai login administrator alternatif dengan kunci dan hak sudo teruji di sesi kedua.
- Tinjau layanan lain, aturan firewall host dan penyedia, serta akses SSH yang masih diperlukan sebelum mengubah aturan. Uji konfigurasi dengan sshd -t sebelum reload. Hindari reset firewall pada host bersama.
- Tinjau hasil pemindaian malware dengan definisi terkini, log autentikasi, akun administratif dan tugas terjadwal. Jika ada indikasi kompromi, tunda transfer rahasia dan rilis sampai insiden ditangani.
- Validasi DNS, sertifikat, pengalihan HTTPS dan pembaruan sertifikat. Uji penerimaan email, notifikasi dan pemulihan sebelum menerima trafik.

## Rilis

Jalankan dari direktori proyek yang sama dengan deployment lama. Pastikan file konfigurasi, jaringan dan volume sesuai. Hindari mencetak konfigurasi yang berisi rahasia.

```sh
docker compose --env-file /etc/nosurat/production.env config -q
# Setelah build dan pemeriksaan image pada ops/release.md
npm run check:deploy -- --env-file /etc/nosurat/production.env --backup-root /mnt/nosurat-backups &&
docker compose --env-file /etc/nosurat/production.env up -d --no-build --pull never
docker compose --env-file /etc/nosurat/production.env ps -a
curl -fsS http://127.0.0.1:8080/api/health
```

Pastikan migrate dan prepare-uploads selesai dengan kode 0 serta postgres dan app sehat. Migrasi menjalankan skema, RLS, indeks, bootstrap dan pemberian izin. Startup web memeriksa versi 10 dan role. Direktori uploads dimiliki UID 1000. Periksa izin baca lampiran lama dan uji unggah serta hapus berkas uji. Health memeriksa database dan akses direktori lokal.

Sesuaikan domain, sertifikat, webroot ACME dan port di nginx.conf sebelum memasang template pada konteks http Nginx host. Setelah sertifikat tersedia, uji dengan `nginx -t` sebelum reload. Verifikasi HTTPS, login admin dengan MFA, akses tenant berbeda, reset email dan pemulihan backup sebelum membuka trafik. Pembatasan API dalam memori berlaku per proses.

Jika migrasi gagal, biarkan trafik ditutup. Periksa status layanan dan log terbatas. Untuk rollback, simpan kondisi terakhir dan pulihkan cadangan sebelum migrasi beserta lampiran, kunci MFA dan konfigurasi versi lama di lingkungan terpisah. Validasi sebelum mengalihkan trafik. Setelah restore tanpa grants, jalankan migrasi versi yang sesuai untuk mengembalikan izin.

## Fase 13 — pemantauan dan pemulihan berkala

Untuk satu proyek Compose, satu aplikasi penulis dan lampiran lokal. Gunakan host Linux dengan Python 3.9+, Docker dan cron. Pastikan direktori kode serta konfigurasi cron hanya dapat diubah administrator. Akses Docker setara dengan akses administratif host. Jangan gunakan alur ini untuk GCS, beberapa replika atau database dengan penulis lain.

Siapkan penyimpanan terenkripsi yang sudah terpasang di luar repo, idealnya di luar VPS. Periksa mount dan buat direktori privat dengan mode 0700. Cadangan mengandung data seluruh tenant. Siapkan ruang untuk salinan lampiran, arsip, hasil restore dan volume PostgreSQL sementara. Atur rotasi log dan kebijakan salinan terpisah. Operasi backup memakai GnuPG. Ikuti [persiapan kunci dan dua mount](backup-security.md) sebelum mengaktifkan cron. Simpan kunci MFA dan konfigurasi terpisah.

```sh
export BACKUP_ROOT=/mnt/nosurat-backups BACKUP_OFFSITE=/mnt/nosurat-offsite
export BACKUP_KEY_FILE=/etc/nosurat/backup.key REQUIRE_MOUNT=1
export APP_PORT=8080 APP_CONTAINER=nosurat_app DB_CONTAINER=nosurat_db
python3 ops/operations.py backup
python3 ops/operations.py monitor
```

Backup menghentikan aplikasi selama penyalinan dan dump. Jalankan pada jendela pemeliharaan. Aplikasi dimulai kembali sebelum verifikasi. Jika host mati di tengah proses, periksa status aplikasi dan jalankan kembali layanan app bila perlu. Verifikasi memakai image database yang sama dalam container sementara tanpa jaringan eksternal. Penanda verified hanya dibuat sesudah pemeriksaan checksum, jumlah baris, lampiran dan pengosongan sesi serta token berhasil. Jika verifikasi gagal setelah enkripsi, bundel yang terbentuk tetap tersedia untuk investigasi. Jika enkripsi gagal, tidak ada backup baru yang siap dipakai. Untuk menguji ulang arsip tepercaya gunakan `python3 ops/operations.py verify --archive "$BACKUP_ROOT/surat-YYYYMMDDTHHMMSSZ"`. Uji ulang tidak memperbarui umur backup.

### Jadwal operasional

Pasang `ops/nosurat.cron` sebagai `/etc/cron.d/nosurat` milik root dengan mode 0644. Waktu mengikuti zona host. Untuk WIB gunakan Asia/Jakarta. Hapus jadwal lama yang duplikat.

- Tanggal 1 pukul 02.15 menjalankan satu backup bulanan. Hanya setelah verifikasi restore berhasil, `scheduled-backup` menghapus arsip terverifikasi dengan nama standar yang lebih lama dari bulan berjalan dan dua bulan sebelumnya. Contoh pada 1 April, Januari dan sebelumnya dihapus. Arsip gagal perlu ditinjau manual. Perintah `backup` manual tidak memicu penghapusan, tetapi hasilnya mengikuti retensi saat jadwal berikutnya berjalan. Simpan arsip permanen terpisah.
- Tanggal 8, 15, 22 dan 28 pukul 03.15, uji restore salinan eksternal terbaru. Tidak ada email tambahan.
- Setiap 30 menit, monitor mencatat status API lokal dan penyimpanan tanpa email, termasuk ketika mount backup lepas. Monitor gagal jika API gagal, ruang kurang dari 10% atau 1 GiB, atau backup bulan ini belum ada setelah pukul 06.00 tanggal 1. Sebelum batas itu backup bulan sebelumnya masih diterima. Jika jadwal terlewat, lakukan backup manual. Dengan interval bulanan, perubahan hingga sekitar satu bulan dapat hilang saat pemulihan.
- Pukul 07.15 cron mengirim satu ringkasan 24 jam. Ganti `MAILTO=root` dengan alamat operasional atau pasang alias root dan uji layanan email cron. Pengiriman ini memakai mailer host. Jangan aktifkan email per pemeriksaan atau per backup.

- Pukul 07.20 tugas pemeliharaan merotasi log monitor, backup dan pemeliharaan di /var/log serta membersihkan [jejak audit](audit.md). Pada host pemantau, tugas rotate-external merotasi log keterjangkauan. Arsip log harian dihapus saat waktu modifikasi terakhir melewati tiga bulan kalender. Jangan pasang rotasi kedua untuk berkas yang sama. Pastikan ops/audit-prune.sql tersedia bersama operations.py. Kedua tugas berjalan tanpa email. Kebijakan ini tidak mengubah log bawaan Docker, sistem operasi, Nginx atau salinan pada layanan lain.

### Pemeriksaan dari luar VPS

Pasang `ops/operations.py` bersama `ops/sealed.py` dan `ops/nosurat-external.cron` pada mesin pemantau terpisah. Sesuaikan VPS_URL ke origin HTTPS aplikasi dan pasang cron sebagai `/etc/cron.d/nosurat-external`. Setiap 30 menit hasil akses HTTPS /api/health masuk log tanpa email. Kegagalan akses juga bisa berasal dari jaringan, TLS, aplikasi atau database.

Untuk menerima laporan meski VPS sedang mati, pindahkan satu-satunya baris cron `report` beserta MAILTO penerima ke mesin pemantau. Teruskan log monitor VPS melalui sistem log tepercaya, tetapkan MONITOR_LOG ke salinannya dan REACHABILITY_LOG ke /var/log/nosurat-reachability.log pada mesin pemantau. Jika hanya menjalankan cron lokal, laporan tidak akan terkirim selama VPS mati dan tidak mencakup pemeriksaan eksternal.

Untuk simulasi lokal di staging jalankan `python3 ops/operations.py load`. Uji memakai 100 GET ke /api/health melalui loopback, lima pekerja, ambang p95 satu detik dan nol kegagalan. Ini belum mengukur transaksi surat, TLS atau kapasitas pengguna.

### Saat terjadi insiden

Hentikan penulisan, pertahankan data lama dan catat waktu insiden. Pilih arsip terverifikasi sebelum insiden. Uji di host terpisah dengan [prosedur pemulihan](README.md), pertahankan database dan lampiran hasil pemulihan di sana. Jalankan migrasi dengan pemilik database pada salinan tersebut untuk mengembalikan izin. Pasang lampiran dengan izin UID 1000 dan gunakan kunci MFA asli. Uji login, MFA, isolasi tenant, unduh lampiran dan penomoran sebelum memindahkan trafik. Catat selisih waktu data terakhir terhadap insiden serta waktu sampai layanan pulih. Jangan biarkan dua database menerima penulisan bersamaan.
