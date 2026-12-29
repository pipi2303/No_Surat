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

## Fase 14 — pemeriksaan sebelum rilis

Jalankan pada host tujuan dengan file privat di luar Git. Untuk instalasi pertama tambahkan --fresh. Gunakan lingkungan shell yang bersih saat deploy agar nilai ekspor lama tidak menggantikan isi file. Konfigurasi ini memakai satu domain dan port 8080.

```sh
python3 ops/preflight.py --env-file /etc/nosurat/production.env --backup-root /mnt/nosurat-backups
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
docker compose --env-file /etc/nosurat/production.env up -d --build
docker compose --env-file /etc/nosurat/production.env ps -a
curl -fsS http://127.0.0.1:8080/api/health
```

Pastikan migrate dan prepare-uploads selesai dengan kode 0 serta postgres dan app sehat. Migrasi menjalankan skema, RLS, indeks, bootstrap dan pemberian izin. Startup web memeriksa versi 10 dan role. Direktori uploads dimiliki UID 1000. Periksa izin baca lampiran lama dan uji unggah serta hapus berkas uji. Health memeriksa database dan akses direktori lokal.

Sesuaikan domain, sertifikat, webroot ACME dan port di nginx.conf sebelum memasang template pada konteks http Nginx host. Setelah sertifikat tersedia, uji dengan `nginx -t` sebelum reload. Verifikasi HTTPS, login admin dengan MFA, akses tenant berbeda, reset email dan pemulihan backup sebelum membuka trafik. Pembatasan API dalam memori berlaku per proses.

Jika migrasi gagal, biarkan trafik ditutup. Periksa status layanan dan log terbatas. Untuk rollback, simpan kondisi terakhir dan pulihkan cadangan sebelum migrasi beserta lampiran, kunci MFA dan konfigurasi versi lama di lingkungan terpisah. Validasi sebelum mengalihkan trafik. Setelah restore tanpa grants, jalankan migrasi versi yang sesuai untuk mengembalikan izin.

## Fase 13 — pemantauan dan pemulihan berkala

Untuk satu proyek Compose, satu aplikasi penulis dan lampiran lokal. Gunakan host Linux dengan Python 3.9+, Docker dan cron. Pastikan direktori kode serta konfigurasi cron hanya dapat diubah administrator. Akses Docker setara dengan akses administratif host. Jangan gunakan alur ini untuk GCS, beberapa replika atau database dengan penulis lain.

Siapkan penyimpanan terenkripsi yang sudah terpasang di luar repo, idealnya di luar VPS. Periksa mount dan buat direktori privat dengan mode 0700. Cadangan mengandung data seluruh tenant. Siapkan ruang untuk salinan lampiran, arsip, hasil restore dan volume PostgreSQL sementara. Terapkan retensi pada penyimpanan tujuan, salinan terpisah dan rotasi log. Skrip tidak menghapus arsip lama atau mengenkripsi sendiri. Simpan kunci MFA dan konfigurasi terpisah.

```sh
export BACKUP_ROOT=/mnt/nosurat-backups
export APP_PORT=8080 APP_CONTAINER=nosurat_app DB_CONTAINER=nosurat_db
python3 ops/operations.py backup
python3 ops/operations.py monitor
```

Backup menghentikan aplikasi selama penyalinan dan dump. Jalankan pada jendela pemeliharaan. Aplikasi dimulai kembali sebelum verifikasi. Jika host mati di tengah proses, periksa status aplikasi dan jalankan kembali layanan app bila perlu. Verifikasi memakai image database yang sama dalam container sementara tanpa jaringan eksternal. Penanda verified hanya dibuat sesudah pemeriksaan checksum, jumlah baris, lampiran dan pengosongan sesi serta token berhasil. Jika verifikasi gagal, arsip tetap tersedia untuk investigasi. Untuk menguji ulang arsip tepercaya gunakan `python3 ops/operations.py verify --archive "$BACKUP_ROOT/surat-YYYYMMDDTHHMMSSZ"`. Uji ulang tidak memperbarui umur backup.

Sesuaikan ops/nosurat.cron sebelum memasangnya sebagai /etc/cron.d/nosurat dengan pemilik root dan mode 0644. Jadwal mengikuti waktu host. Contoh menjalankan backup pukul 02.15 serta monitor setiap lima menit. Atur MAILTO dan pengiriman email cron di host atau hubungkan log ke sistem pemantauan. Uji penerimaan peringatan. Monitor memberi exit code 1 bila API gagal, usia backup melebihi 26 jam, backup belum ada, atau ruang tersisa di lokasi backup kurang dari 10% atau 1 GiB. Alarm bisa muncul saat aplikasi dihentikan untuk backup. Pantau juga disk Docker bila lokasinya berbeda.

Untuk simulasi lokal di staging jalankan `python3 ops/operations.py load`. Uji memakai 100 GET ke /api/health melalui loopback, lima pekerja, ambang p95 satu detik dan nol kegagalan. Ini belum mengukur transaksi surat, TLS atau kapasitas pengguna.

### Saat terjadi insiden

Hentikan penulisan, pertahankan data lama dan catat waktu insiden. Pilih arsip terverifikasi sebelum insiden. Uji di host terpisah dengan [prosedur pemulihan](README.md), pertahankan database dan lampiran hasil pemulihan di sana. Jalankan migrasi dengan pemilik database pada salinan tersebut untuk mengembalikan izin. Pasang lampiran dengan izin UID 1000 dan gunakan kunci MFA asli. Uji login, MFA, isolasi tenant, unduh lampiran dan penomoran sebelum memindahkan trafik. Catat selisih waktu data terakhir terhadap insiden serta waktu sampai layanan pulih. Jangan biarkan dua database menerima penulisan bersamaan.
