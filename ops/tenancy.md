# Operasional multi-tenant No Surat

## Sebelum menjalankan versi ini

Ikuti [panduan produksi Fase 12](production.md) dengan PostgreSQL 16 khusus aplikasi. Migrasi dijalankan oleh pemilik tabel. Layanan web memakai nosurat_web dengan izin terbatas pada metadata platform dan ringkasan perusahaan. Semua kueri bisnis harus menggunakan `db` dari `src/db/index.ts`, termasuk transaksi. Jangan menggunakan pool atau maintenance langsung dalam fitur bisnis. Role runtime dan identitas tenant berlaku lokal per transaksi. RLS melindungi terhadap kueri bisnis yang lupa memfilter tenant. Pemilik database dan operator infrastruktur tetap merupakan pihak tepercaya.

1. Hentikan semua penulisan dan instance lama. Buat serta uji [cadangan penuh](README.md) termasuk berkas. Cadangan ini mencakup seluruh perusahaan. Untuk GCS simpan salinan objek secara terpisah.
2. Uji startup pada salinan database. Pastikan referensi departemen, jenis surat, klasifikasi dan lampiran lama valid. Kegagalan validasi membatalkan transaksi migrasi. Periksa data yang tidak konsisten sebelum mengulang.
3. Jalankan layanan migrate sebelum web. Untuk proses produksi di luar Compose, jalankan `NODE_ENV=production npm run db:migrate` sebagai pemilik lalu mulai server menggunakan akun nosurat_web dan sandinya. Jangan gunakan drizzle-kit push untuk menggantikan migrasi.
4. Verifikasi data lama di `main`, jumlah surat, nomor terakhir, lampiran, audit, dan pengguna. Uji akun staf dan admin. Setelah verifikasi, jalankan instance lain dengan versi yang sama.
5. Bila perlu rollback, hentikan versi baru, simpan kondisi terakhir dan pulihkan cadangan pra-migrasi ke database terpisah beserta lampirannya. Rekonsiliasi tulisan baru sebelum beralih. **Jangan jalankan versi lama pada database multi-tenant**, karena kode lama dapat membaca data lintas perusahaan memakai koneksi pemilik tabel.

## Login dan keanggotaan

Kolom kode perusahaan memakai slug, misalnya `main` atau `beta`. Klien API mengirim `X-Surat-Tenant` saat login dan pada setiap permintaan termasuk unduhan. Tanpa header, aplikasi memilih `main`. Slug bukan bukti akses. Sesi kredensial terikat pada perusahaan. Login memerlukan email dan kata sandi.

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

### Masa berlaku perusahaan

Platform Owner dapat memilih masa uji coba, langganan berjangka atau akses tanpa batas waktu saat membuat perusahaan dan melalui **Kelola Perusahaan → Atur paket**. Tentukan hari terakhir akses dalam WIB. Uji coba memakai fitur dan kuota paket yang dipilih. Nama Basic di tampilan tetap memakai kode Starter di API. Konfigurasi disimpan dalam JSON kebijakan yang sudah ada tanpa migrasi skema. Tenant lama tanpa pengaturan masa berlaku tetap memiliki akses tanpa batas waktu.

Permintaan API tenant setelah pukul 00.00 WIB pada hari berikutnya ditolak, termasuk login dan aktivasi undangan. Data yang sudah dimuat di perangkat dapat tetap terlihat hingga halaman dimuat ulang. Perusahaan utama main selalu tersedia bagi operator. Periksa filter **Berakhir dalam ≤ 7 hari** untuk menindaklanjuti perpanjangan. Peringatan muncul di aplikasi. Pembayaran, pengiriman email pengingat dan perpanjangan otomatis tidak dijalankan.

Untuk mengaktifkan kembali akses setelah masa berakhir, pilih **Perpanjang paket**, masukkan tanggal baru atau pilih tanpa batas waktu, kemudian simpan. Sesi, tautan reset dan undangan yang lama dicabut. Pengguna harus masuk kembali. Kirim ulang undangan yang diperlukan. Arsip, kuota terpakai dan riwayat tetap tersimpan. Penangguhan manual tetap terpisah dan harus dibuka terlebih dahulu jika perusahaan juga ditangguhkan.

### Pengaturan dan kuota

| Paket | Pengguna aktif | Departemen aktif | Registrasi per bulan | Penyimpanan |
| --- | ---: | ---: | ---: | ---: |
| Basic (Starter) | 5 | 10 | 100 | 1.024 MiB |
| Professional | 25 | 25 | 1.000 | 10.240 MiB |
| Enterprise | Tanpa batas | Tanpa batas | Tanpa batas | Tanpa batas |

Semua tenant lama dan baru mulai dengan Enterprise. Pengaturan laporan dan audit lama dipertahankan. Starter menyertakan surat keluar, laporan, CSV dan cetak. Professional dan Enterprise menyertakan semua fitur dengan kuota berbeda. Paket adalah preset teknis, tanpa tagihan otomatis.

1. Operator memilih kode perusahaan dan paket. Pilihan Add-on memberikan akses tambahan, Blokir menutup akses. Pilihan Paket mengikuti preset. Mengubah paket mereset angka kuota dan mempertahankan add-on, blokir dan preferensi perusahaan.
2. Isikan kuota khusus jika perlu. Nilai 0 menghentikan penambahan. Kolom kosong berarti tanpa batas. Pengguna dan departemen nonaktif tidak dihitung. Aktivasi ulang diperiksa seperti penambahan.
3. Simpan perubahan. Admin perusahaan dapat mematikan dan mengaktifkan kembali fitur yang diberikan. CSV dan Excel memerlukan laporan aktif.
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

**Aktifkan kembali** memerlukan alasan dan membuka login baru. Sesi lama tetap tidak berlaku. Buat undangan baru jika onboarding belum selesai. Setelah pemulihan database, terbitkan ulang semua undangan yang diperlukan.

### Uji dashboard

Jalankan `node --import tsx tests/platform.integration.ts` dengan konfigurasi QA di atas. Gunakan database uji terisolasi. Uji membuat tenant dan akun, menerbitkan surat, mencoba pemakaian ulang tautan aktivasi, menguji penggantian admin, menangguhkan perusahaan lalu membuka kembali arsipnya. Data uji tetap ada sampai lingkungan uji dibuang.

### Tindak lanjut onboarding dan riwayat

Status **Aktif** pada dashboard berarti akses perusahaan dibuka dan setidaknya satu Super Admin non-demo aktif. **Menunggu aktivasi** berarti belum ada admin aktif, tetapi ada undangan yang masih berlaku. **Perlu admin** berarti perusahaan diizinkan masuk tetapi tidak memiliki admin aktif maupun undangan yang berlaku. Status **Ditangguhkan** selalu didahulukan.

Filter **Belum ada admin aktif** dan **Undangan kedaluwarsa** membantu operator menindaklanjuti onboarding. Setelah undangan kedaluwarsa, pilih **Kelola admin** lalu **Terbitkan ulang**. Membuat undangan duplikat tidak menggantikan tautan yang sudah ada. Muat ulang panel jika operator lain telah mengubah undangan. Penerbitan ulang dan pencabutan menggunakan ID undangan terbaru. ID ini berbeda dari token aktivasi dan tidak bisa dipakai untuk masuk.

**Riwayat platform** tersedia untuk perusahaan aktif maupun ditangguhkan. Terdapat 20 peristiwa per halaman, dengan waktu WIB, pelaku, dan uraian tindakan. Riwayat ini hanya mencakup onboarding, aktivasi, tindakan operator, dan perubahan paket oleh operator. Isian alasan perubahan status terlihat di riwayat. Hindari mencantumkan kata sandi, tautan aktivasi atau isi surat di dalam alasan.

## Fase 9 — Hak akses per tenant

Migrasi 7 memperbarui katalog izin saat startup, termasuk pemisahan hak baca laporan dan ekspor. Izin berlaku dalam batas fitur langganan. Akses operator platform tetap mengikuti PLATFORM_OWNER_UID di tenant main.

| Tindakan | Super Admin | Admin GA/HRD | Staff | Auditor |
|---|---|---|---|---|
| Arsip, laporan dan unduh lampiran | Seluruh tenant sendiri | Seluruh tenant sendiri | Departemen sendiri, publik dan internal | Lintas departemen, publik dan internal |
| Buat, edit, terbitkan dan unggah | Ya | Ya | Sesuai lingkup | Tidak |
| Batalkan surat, hapus lampiran | Ya | Ya | Tidak | Tidak |
| Ekspor CSV, Excel, JSON dan cetak aplikasi | Ya | Ya | Tidak | Tidak |
| Audit tenant | Lengkap | Lengkap | Tidak | Ringkasan aktivitas |
| Daftar pengguna | Kelola | Baca | Tidak | Tidak |
| Ubah identitas perusahaan dan uji sistem | Ya | Tidak | Tidak | Tidak |

Tinjau akun Staff aktif tanpa departemen sebelum rilis. Tetapkan departemen agar akses surat berfungsi. Perubahan peran atau departemen mencabut sesi dan tautan reset akun tersebut. Pengguna harus login kembali. Pembatasan ekspor berlaku pada fungsi aplikasi. Pengguna masih dapat menyalin atau mencetak data yang sudah tampil melalui browser.

Untuk uji regresi, gunakan server localhost sementara dengan tenant main Enterprise dan data master awal. Atur QA_PORT, QA_EMAIL dan QA_MAIN_PASSWORD milik Super Admin uji. Jalankan `node --import tsx tests/roles.integration.ts`. Uji membuat akun, surat dan lampiran. Jangan menjalankannya pada database produksi.

## Fase 10 — Peran khusus

Buka **Manajemen Pengguna → Kelola peran khusus** sebagai Super Admin tenant. Pilih nama unik dan peran dasar, kemudian centang izin tambahan. Simpan dan kembali ke formulir pengguna. Pilih peran khusus saat membuat atau mengedit akun. Satu akun menggunakan satu peran.

- Staff membaca surat publik dan internal pada departemen yang ditetapkan.
- Auditor membaca surat publik dan internal lintas departemen. Jika diberikan, izin audit hanya menampilkan ringkasan.
- Admin GA/HRD membaca semua klasifikasi, termasuk surat rahasia lintas departemen. Gunakan dasar ini hanya untuk petugas yang berwenang.
- Dashboard, arsip dalam lingkup peran dan data master tetap dapat dilihat. Mengosongkan semua izin tambahan tidak menonaktifkan akun. Untuk menghentikan seluruh akses, nonaktifkan pengguna.
- Untuk petugas pembuat draft, pilih Staff dan centang Buat draft. Tambahkan Ubah surat jika petugas juga boleh menyunting surat yang sudah ada. Registrasi langsung memerlukan izin membuat draft dan menerbitkan nomor. Penerbitan draft yang ada hanya memerlukan izin menerbitkan nomor.
- Peran dasar tidak dapat diubah setelah dibuat. Buat peran baru jika lingkup data perlu berubah. Pindahkan pengguna termasuk akun nonaktif sebelum menghapus peran lama.
- Perubahan peran mencabut sesi dan tautan reset anggotanya. Audit mencatat perubahan. Jika ada perubahan bersamaan, muat ulang untuk membaca revisi terbaru.

Migrasi 8 menambahkan tabel custom_roles dengan RLS dan referensi gabungan perusahaan, ID peran, serta peran dasar. Akun lama tetap menggunakan peran bawaan. Sebelum rilis, buat dan uji cadangan. Jalankan uji integrasi hanya di lingkungan sementara dengan tenant main dan beta, data master awal, serta variabel QA_PORT, QA_EMAIL, QA_MAIN_PASSWORD, QA_BETA_PASSWORD. Gunakan `node --import tsx tests/customRoles.integration.ts`.

## Fase 11 — Keamanan akun dan sesi

### Persiapan sebelum rilis

1. Buat kunci acak 32 byte sekali di pengelola rahasia. Format `MFA_ENCRYPTION_KEY` adalah 64 karakter heksadesimal. Contoh generator di terminal privat adalah `openssl rand -hex 32`. Jangan menyalin kunci ke repositori, log, tiket atau chat.
2. Gunakan kunci yang sama pada semua replika. Simpan salinan terenkripsi terpisah dari backup PostgreSQL. Jangan menimpa atau mengganti kunci saat memperbarui aplikasi. Belum ada migrasi rotasi kunci. Kunci lama diperlukan untuk membaca rahasia TOTP pada backup dan akun yang sudah aktif.
3. Untuk produksi, tetapkan `MFA_REQUIRE_ADMINS=true`. Server menolak startup jika kunci kosong atau salah format. Mode kompatibilitas `auto` mewajibkan MFA untuk Super Admin termasuk operator platform hanya bila kunci tersedia. Mode `false` mengizinkan pendaftaran sukarela. Akun yang sudah mendaftar tetap memerlukan faktor kedua di semua mode.
4. Pastikan waktu server sinkron, aplikasi dilayani lewat HTTPS dan setiap administrator memiliki aplikasi Authenticator. Daftarkan admin di lingkungan tepercaya sebelum membuka akses umum. Hindari membagikan akun. Siapkan admin cadangan.
5. Pastikan migrasi versi 9 sudah diterapkan. Uji login, logout, pemulihan, dan pencabutan sesi pada lingkungan uji. Sesi Google lama tidak berlaku. Pastikan akun lama memiliki kata sandi atau akses pemulihan sebelum pembaruan. API bisnis hanya menerima sesi Office Letter System. Akses operator tetap mensyaratkan login kata sandi.

### Penggunaan dan pemulihan

- Setelah kredensial benar, HTTP 202 dengan challenge setup atau required berarti login belum selesai. Tidak ada sesi sebelum faktor kedua berhasil. Pengaturan QR berlaku 10 menit. Kode TOTP enam digit berganti tiap 30 detik, dengan toleransi satu interval untuk perbedaan waktu. Lima kode salah pada MFA aktif memblokir verifikasi selama lima menit.
- Daftarkan akun opsional melalui Keamanan Akun. Simpan delapan kode pemulihan di tempat aman terpisah. Bila ponsel hilang, gunakan satu kode untuk masuk dan kode lain bersama kata sandi saat mengganti Authenticator. Siapkan kode cadangan baru sebelum habis. Kode lama tidak berlaku setelah diganti. Reset kata sandi via email tidak menghapus MFA. Jika seluruh faktor dan kode hilang, tidak tersedia jalur pemulihan mandiri.
- Perubahan keamanan mengakhiri sesi dan tautan reset terkait. Setiap sesi memiliki batas absolut delapan jam dan batas tidak aktif 30 menit sejak permintaan terautentikasi terakhir. Pencabutan berlaku pada permintaan berikutnya. Label perangkat berasal dari User-Agent dan hanya merupakan petunjuk.
- Gunakan server localhost dan database uji yang masih baru, bukan produksi. Jalankan `node --import tsx tests/security.integration.ts` dengan MFA wajib, akun main sebagai operator dan akun beta yang belum terdaftar MFA. Gunakan QA_PORT, QA_EMAIL, QA_MAIN_PASSWORD dan QA_BETA_PASSWORD. Uji ini mengubah akun dan membuat data. Gunakan database terpisah tanpa kewajiban MFA untuk suite lama yang menguji login satu langkah.

### Verifikasi admin utama

Secara bawaan `OWNER_EMAIL_OTP=false` mempertahankan Authenticator. Pastikan `PLATFORM_OWNER_UID` cocok dengan Super Admin pinus.admin888@gmail.com di tenant main. Setelah uji pengiriman dan konfirmasi penerimaan, setel `OWNER_EMAIL_OTP=true` pada layanan app lalu buat ulang container app. Login dan perubahan kata sandi menggunakan OTP email terpisah. Uji login melalui jendela privat. Jika pengiriman bermasalah, operator server dapat mengembalikan pengaturan ke false dan membuat ulang app untuk memakai Authenticator yang telah terdaftar. Jangan menghapus kunci MFA atau data enrollment lama. Konfigurasikan pengirim seperti pada pemulihan kata sandi sebelum deployment. Jika pengiriman gagal, verifikasi ditolak. OTP berlaku lima menit, hanya sekali pakai, dan hilang saat proses aplikasi dimulai ulang. Gunakan satu replika aplikasi. Akun lain tetap mengikuti kebijakan MFA tenant.

### Dashboard Multi-Tenant

Operator platform masuk melalui tenant `main` dengan akun Super Admin yang UID-nya cocok dengan `PLATFORM_OWNER_UID`. Setelah login, halaman awal menampilkan ringkasan perusahaan. **Dashboard Surat** membuka ruang kerja surat perusahaan utama. Super Admin tenant biasa tetap masuk ke dashboard surat dan hanya dapat mengatur fitur perusahaannya sendiri.

Setiap kartu menghitung perusahaan unik dalam satu kategori. Sebuah perusahaan bisa muncul pada beberapa kartu. Misalnya, tiga undangan terbuka milik satu perusahaan dihitung sebagai satu perusahaan. Pilih kartu untuk membuka daftar yang sudah difilter. **Kelola Perusahaan** membuka semua perusahaan, termasuk pengelolaan admin dan undangan. **Paket & Fitur** mengatur paket, kuota, dan masa berlaku. Daftar paket yang perlu ditinjau menampilkan maksimal enam perusahaan dan mengarah langsung ke pengaturan paket masing-masing.

Saat mengaktifkan pemilik, pastikan identitas, tenant, dan MFA sudah benar. Cabut sesi serta tautan reset lama akun tersebut sebelum menerapkan UID. Pemulihan kata sandi mandiri untuk pemilik platform diblokir. Simpan akses pemulihan administratif dengan aman.
