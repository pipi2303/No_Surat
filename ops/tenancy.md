# Operasional multi-tenant No Surat

## Sebelum menjalankan versi ini

Gunakan PostgreSQL 15 atau lebih baru karena view keanggotaan memakai `security_invoker`. Pengujian dilakukan pada PostgreSQL 16. Gunakan database khusus aplikasi. Akun migrasi harus memiliki tabel, dapat membuat skema aplikasi di public, dan dapat menjalankan `SET ROLE nosurat_runtime`. Jika akun tidak memiliki CREATEROLE, DBA perlu menyiapkan role berikut satu kali dan memberikan membership kepada akun aplikasi. Sesuaikan nama akun.

```sql
CREATE ROLE nosurat_runtime NOLOGIN NOINHERIT NOBYPASSRLS;
GRANT nosurat_runtime TO app_user;
```

Bila role belum ada dan akun memiliki izin, migrasi membuatnya. Hindari akun superuser untuk layanan web. Koneksi pemilik tabel tetap memiliki akses lintas tenant untuk migrasi, pemilihan perusahaan dan pekerjaan operator. Semua kueri bisnis harus menggunakan `db` dari `src/db/index.ts`, termasuk transaksi. Jangan menggunakan pool atau maintenance langsung dalam fitur bisnis. Role runtime dan identitas tenant berlaku lokal per transaksi. RLS melindungi terhadap kueri bisnis yang lupa memfilter tenant. Pemilik database dan operator infrastruktur tetap merupakan pihak tepercaya.

1. Hentikan semua penulisan dan instance lama. Buat serta uji [cadangan penuh](README.md) termasuk berkas. Cadangan ini mencakup seluruh perusahaan. Untuk GCS simpan salinan objek secara terpisah.
2. Uji startup pada salinan database. Pastikan referensi departemen, jenis surat, klasifikasi dan lampiran lama valid. Kegagalan validasi membatalkan transaksi migrasi. Periksa data yang tidak konsisten sebelum mengulang.
3. Jalankan satu instance dengan konfigurasi produksi yang sudah ada. Startup menjalankan `ensureSchema` lalu `migrateTenancy` secara otomatis. Jangan gunakan `drizzle-kit push` untuk menggantikan migrasi karena kebijakan RLS, grants, view dan constraint tambahan dikelola oleh SQL startup.
4. Verifikasi data lama di `main`, jumlah surat, nomor terakhir, lampiran, audit, dan pengguna. Uji akun staf dan admin. Setelah verifikasi, jalankan instance lain dengan versi yang sama.
5. Bila perlu rollback, hentikan versi baru, simpan kondisi terakhir dan pulihkan cadangan pra-migrasi ke database terpisah beserta lampirannya. Rekonsiliasi tulisan baru sebelum beralih. **Jangan jalankan versi lama pada database multi-tenant**, karena kode lama dapat membaca data lintas perusahaan memakai koneksi pemilik tabel.

## Login dan keanggotaan

Kolom kode perusahaan memakai slug, misalnya `main` atau `beta`. Klien API mengirim `X-Surat-Tenant` saat login dan pada setiap permintaan termasuk unduhan. Tanpa header, aplikasi memilih `main`. Slug bukan bukti akses. Sesi kredensial terikat pada perusahaan dan Google membutuhkan email terverifikasi yang telah didaftarkan di perusahaan tersebut. Akun Google lama dengan UID Firebase juga harus cocok dengan UID terdaftar.

Satu baris users mewakili satu akun perusahaan. View `tenant_memberships` menampilkan keanggotaan, role, departemen dan status dari baris tersebut. Email dapat dipakai di beberapa perusahaan dengan UID internal, password dan hak akses yang independen. Keluar lalu masuk dengan kode lain untuk berpindah. Browser menggunakan satu cookie sesi password per origin, sehingga tab lama perlu masuk lagi jika cookie diganti.

## Membuat perusahaan

Jalankan dari direktori aplikasi setelah bootstrap awal, dengan variabel koneksi yang sama seperti server. Masukkan password minimal 12 karakter lewat secret environment `TENANT_ADMIN_PASSWORD`. Contoh berikut memakai Bash dan tidak mencantumkan password dalam argumen.

```bash
read -rs -p 'Password admin baru ' TENANT_ADMIN_PASSWORD
export TENANT_ADMIN_PASSWORD
node --import tsx src/db/provision.ts beta "PT Beta" BETA admin@beta.example
unset TENANT_ADMIN_PASSWORD
```

Urutan argumen adalah slug, nama, kode untuk penomoran, dan email admin. Slug memakai huruf kecil, angka serta tanda hubung, maksimum 48 karakter. Pembuatan dilakukan dalam satu transaksi. Perusahaan mendapat SUPER_ADMIN, master awal, aturan penomoran, dan catatan audit tanpa menyalin data pelanggan atau akun demo. Lengkapi profil perusahaan setelah login.

## Paket & Fitur

Super Admin perusahaan dapat membuka menu Paket & Fitur untuk melihat pemakaian dan mengatur fitur yang diberikan. Hak pengguna tetap mengikuti role. Perubahan paket tidak memberikan hak admin, membuka surat departemen lain, atau menonaktifkan pencatatan audit.

### Menunjuk operator

Pengelolaan lintas perusahaan nonaktif secara default. Untuk menunjuk satu operator, cari UID akun aktif yang telah diverifikasi di tenant main melalui koneksi pemilik database.

```sql
SELECT u.uid, u.email FROM users u JOIN tenants t ON t.id=u.tenant_id
WHERE t.slug='main' AND u.role_code='SUPER_ADMIN' AND u.is_active
  AND NOT u.is_demo AND u.password_hash<>'';
```

Setel variabel server `PLATFORM_OWNER_UID` ke UID akun pilihan di semua instance, lalu mulai ulang proses aplikasi. Untuk Compose, buat ulang layanan aplikasi agar variabel baru terbaca. Operator harus masuk dengan kata sandi di main. Super Admin lain hanya dapat mengubah preferensi lokal. Operator melihat daftar kode perusahaan, pengaturan dan jumlah pemakaian. Halaman ini tidak memberikan akses ke isi arsip perusahaan lain. Hapus variabel dan mulai ulang untuk mencabut penunjukan.

### Pengaturan dan kuota

| Paket | Pengguna aktif | Departemen aktif | Registrasi per bulan | Penyimpanan |
| --- | ---: | ---: | ---: | ---: |
| Starter | 5 | 10 | 100 | 1.024 MiB |
| Professional | 25 | 25 | 1.000 | 10.240 MiB |
| Enterprise | Tanpa batas | Tanpa batas | Tanpa batas | Tanpa batas |

Semua tenant lama dan baru mulai dengan Enterprise. Pengaturan laporan dan audit lama dipertahankan. Starter menyertakan surat keluar, laporan, CSV dan cetak. Professional menyertakan semua fitur kecuali Google SSO. Enterprise menyertakan semuanya. Paket adalah preset teknis, tanpa tagihan otomatis.

1. Operator memilih kode perusahaan dan paket. Pilihan Add-on memberikan akses tambahan, Blokir menutup akses. Pilihan Paket mengikuti preset. Mengubah paket mereset angka kuota dan mempertahankan add-on, blokir dan preferensi perusahaan.
2. Isikan kuota khusus jika perlu. Nilai 0 menghentikan penambahan. Kolom kosong berarti tanpa batas. Pengguna dan departemen nonaktif tidak dihitung. Aktivasi ulang diperiksa seperti penambahan.
3. Simpan perubahan. Admin perusahaan dapat mematikan dan mengaktifkan kembali fitur yang diberikan. CSV dan Excel memerlukan laporan aktif. Pengaturan Google hanya dapat dimatikan jika ada Super Admin dengan kata sandi. Pastikan kredensial tersebut berfungsi sebelum mematikan SSO.
4. API membaca konfigurasi setiap permintaan. Muat ulang halaman lain untuk menyelaraskan menu. Jika dua admin mengedit bersamaan, versi lama ditolak. Muat ulang lalu tinjau perubahan sebelum menyimpan kembali.

Pemakaian registrasi dihitung dari catatan REGISTER_LETTER mulai awal bulan WIB. Draft belum mengonsumsi kuota. Pembatalan tidak mengembalikannya. Riwayat sebelum migrasi bergantung pada kelengkapan audit lama. Penyimpanan menghitung jumlah byte lampiran yang tercatat, 1 MiB sama dengan 1.048.576 byte. Tidak ada penghapusan otomatis ketika kuota turun. Arsip dan unduhan lama tetap tersedia sesuai hak pengguna. Kategori yang dimatikan menjadi hanya baca. Menonaktifkan kelola lampiran memblokir unggah dan hapus. Penonaktifan audit lengkap menyembunyikan daftar audit, aktivitas dashboard dan snapshot detail.

Tombol keluaran aplikasi memerlukan otorisasi server sebelum memproses data yang sudah dimuat di browser. Pengaturan ini tidak membatasi fungsi cetak bawaan browser atau penyalinan manual data yang memang boleh dibaca.

## Uji integrasi

Jalankan hanya di server lokal khusus uji dengan dua tenant `main` dan `beta`, master bawaan, email admin sama, semua fitur aktif dan urutan HRD/SK pada tahun berjalan sama. Siapkan QA_PORT, QA_EMAIL, QA_MAIN_PASSWORD dan QA_BETA_PASSWORD. Perintah berikut membuat surat dan mencatat aktivitas pada kedua perusahaan.

```bash
node --import tsx tests/tenancy.integration.ts
```

Untuk menguji paket, tunjuk admin main sebagai operator di lingkungan uji. Jalankan pengujian ini setelah pengujian isolasi. Gunakan tenant beta khusus uji dengan preferensi awal standar. Pengujian membuat data, mengubah paket sementara dan mengembalikan kebijakan di akhir.

```bash
node --import tsx tests/subscriptions.integration.ts
```

## Dashboard Platform Owner

Masuk di `main` menggunakan kata sandi akun yang ditunjuk melalui `PLATFORM_OWNER_UID`. Menu **Kelola Perusahaan** menampilkan status, paket, pemakaian empat kuota, jumlah admin dan undangan. Gunakan pencarian atau filter untuk menemukan perusahaan yang perlu ditindaklanjuti. **Atur paket** membuka halaman paket untuk tenant yang dipilih. **Kelola admin** di main memakai Manajemen Pengguna lokal.

### Onboarding dan akses admin

1. Pilih **Tambah perusahaan**, masukkan nama, kode login unik, kode penomoran, paket awal, nama dan email Super Admin. Kode login dipakai saat masuk. Kode penomoran digunakan dalam format nomor surat. Pembuatan perusahaan, master awal, paket, audit dan undangan berada dalam satu transaksi.
2. Salin tautan sekali pakai yang ditampilkan setelah berhasil. Gunakan domain HTTPS publik yang benar. Berikan hanya kepada penerima melalui saluran pribadi yang tepercaya. Aplikasi belum mengirim email. Siapa pun dengan tautan dan email tujuan dapat mengaktifkan akun Super Admin. Jangan menaruh tautan di tiket publik, log atau tangkapan layar.
3. Penerima membuka tautan, memasukkan alamat email undangan dan membuat kata sandi minimal 12 karakter. Token dikeluarkan dari bilah alamat setelah halaman dibuka. Jika halaman dimuat ulang sebelum aktivasi selesai, buka kembali tautan asli. Setelah aktivasi, masuk dengan kode perusahaan dan lengkapi identitas perusahaan.
4. Tautan berlaku 24 jam. Untuk mengganti tautan, pilih **Kelola admin** lalu **Terbitkan ulang**. Tautan sebelumnya langsung gugur. **Cabut** membatalkan undangan. Kuota pengguna diperiksa saat penerbitan dan aktivasi. Undangan belum aktif tidak memesan tempat. Jika kuota penuh saat aktivasi, sesuaikan kuota dan coba kembali sebelum tautan kedaluwarsa.
5. Untuk mengganti admin, undang pengganti dan pastikan akun baru sudah aktif sebelum menonaktifkan akun lama. Setidaknya satu Super Admin aktif dengan kata sandi harus dipertahankan. Operator dapat mengelola akses admin melalui undangan dan status. Tidak ada tombol untuk masuk sebagai pelanggan atau melihat kata sandi mereka. Pemberian akses Super Admin merupakan tindakan istimewa yang dicatat di audit tenant tujuan.

### Penangguhan dan pemulihan

**Tangguhkan** memerlukan alasan. Akses API tenant ditutup, sesi kata sandi dan undangan dicabut. Permintaan yang sudah selesai dan data yang sudah dimuat pada perangkat pengguna tidak dapat ditarik kembali. Arsip, lampiran, akun, pengaturan dan nomor yang sudah digunakan tetap tersimpan. Tenant utama tidak dapat ditangguhkan.

**Aktifkan kembali** memerlukan alasan dan membuka login baru. Sesi lama tetap tidak berlaku. SSO memerlukan autentikasi Google baru. Buat undangan baru jika onboarding belum selesai. Setelah pemulihan database, terbitkan ulang semua undangan yang diperlukan.

### Uji dashboard

Jalankan `node --import tsx tests/platform.integration.ts` dengan konfigurasi QA di atas. Gunakan database uji terisolasi. Uji membuat tenant dan akun, menerbitkan surat, mencoba pemakaian ulang tautan aktivasi, menguji penggantian admin, menangguhkan perusahaan lalu membuka kembali arsipnya. Data uji tetap ada sampai lingkungan uji dibuang.

### Tindak lanjut onboarding dan riwayat

Status **Aktif** pada dashboard berarti akses perusahaan dibuka dan setidaknya satu Super Admin non-demo aktif. **Menunggu aktivasi** berarti belum ada admin aktif, tetapi ada undangan yang masih berlaku. **Perlu admin** berarti perusahaan diizinkan masuk tetapi tidak memiliki admin aktif maupun undangan yang berlaku. Status **Ditangguhkan** selalu didahulukan.

Filter **Belum ada admin aktif** dan **Undangan kedaluwarsa** membantu operator menindaklanjuti onboarding. Setelah undangan kedaluwarsa, pilih **Kelola admin** lalu **Terbitkan ulang**. Membuat undangan duplikat tidak menggantikan tautan yang sudah ada. Muat ulang panel jika operator lain telah mengubah undangan. Penerbitan ulang dan pencabutan menggunakan ID undangan terbaru. ID ini berbeda dari token aktivasi dan tidak bisa dipakai untuk masuk.

**Riwayat platform** tersedia untuk perusahaan aktif maupun ditangguhkan. Terdapat 20 peristiwa per halaman, dengan waktu WIB, pelaku, dan uraian tindakan. Riwayat ini hanya mencakup onboarding, aktivasi, tindakan operator, dan perubahan paket oleh operator. Isian alasan perubahan status terlihat di riwayat. Hindari mencantumkan kata sandi, tautan aktivasi atau isi surat di dalam alasan.
