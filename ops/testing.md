# Pengujian E2E lokal

Gunakan Node dan npm sesuai versi proyek, Python 3, Docker aktif dengan image
`postgres:16-alpine`, dan dependensi proyek dari `npm ci`. Untuk pengujian
browser, sediakan Playwright (diuji dengan 1.61.0) dan Chromium yang sesuai.
Jika Playwright terpasang terpisah, arahkan NODE_PATH ke direktori node_modules
instalasi tersebut sebelum menjalankan npm.

```sh
node -p "require('playwright/package.json').version"
npm run test:e2e
npm run test:e2e -- --suite browser
```

Untuk mengulang beberapa kelompok sekaligus gunakan `npm run test:e2e -- --suite integrity --suite tenants`.

Perintah lengkap menjalankan semua kelompok. Ganti argumen browser untuk
mengulang satu kelompok. Kegagalan dilaporkan dengan status keluar nonnol.

| Kelompok | Cakupan |
| --- | --- |
| browser | Build Vite, login, draf, lampiran, registrasi, pembatalan, ekspor, audit, logout, tampilan seluler dan PWA |
| access | Konfigurasi produksi, peran standar dan peran khusus |
| tenants | Isolasi tenant, langganan dan pengelolaan platform |
| security | MFA wajib untuk admin |
| mail | Reset kata sandi dengan simulasi pengiriman email |
| integrity | Konsistensi transaksi dan rollback saat audit gagal |

Secara default runner membuat container PostgreSQL sementara di loopback dan database
terpisah per kelompok. Server uji memakai salinan kode, kredensial acak dan
penyimpanan sementara. Build browser memperbarui dist lokal. Pengujian ini
tidak memverifikasi TLS VPS, pengiriman SMTP nyata atau beban produksi.
Lihat [pengujian performa](performance.md) untuk uji beban terpisah.

## Registrasi serentak

Jalankan `npm run test:e2e -- --suite integrity` untuk menguji transaksi
dengan dua koneksi aplikasi. Skenario meliputi 10 pengiriman ulang dengan
kunci yang sama, 20 registrasi berbeda dan 6 penerbitan draf yang sama.
Trigger di database sementara menyimulasikan kegagalan audit dan SQLSTATE
55P03. Periksa hasil akhir nomor, baris surat, audit dan file lampiran.
Pesan kegagalan transaksi yang sengaja dipicu akan terlihat di log.

Dalam tiap proses aplikasi, pembuatan surat dan penerbitan draf satu tenant
diproses bergiliran sebelum meminta koneksi. Maksimal 64 permintaan menunggu
selama paling lama 15 detik per tenant. Penguncian dan pemeriksaan kuota
PostgreSQL tetap berlaku untuk semua proses. Waktu tunggu antrean terpisah
dari waktu transaksi dan waktu menunggu koneksi.

Jika registrasi menerima HTTP 503, periksa arsip sebelum mencoba lagi.
Untuk mengulang pembuatan surat yang sama melalui API, gunakan kembali
Idempotency-Key dan isi permintaan yang sama. Pantau frekuensi queue_busy,
connection_unavailable dan 55P03. Jika berulang, periksa beban server,
waktu tunggu koneksi dan transaksi yang menahan lock.

## Fase 24 — stabilitas dan pemulihan

Jalankan `npm run test:stability` untuk tiga menit beban berkala setelah
simulasi gangguan dan lonjakan. Pilih durasi 3 sampai 60 menit, misalnya
`npm run test:stability -- --minutes 30`. Waktu penyiapan data dan validasi
ditambahkan di luar durasi tersebut. Gunakan Docker dengan postgres:16-alpine
dan dependensi pengembangan yang sama dengan [uji kapasitas](performance.md).

Runner membuat server produksi sementara di loopback, database terpisah
dengan 100.000 surat sintetis, 100 tenant dan 200 sesi. Perantara TCP
khusus pengujian memutus koneksi server sementara ke PostgreSQL. Driver
memeriksa database melalui koneksi terpisah. Pesan kegagalan health check
dan koneksi idle saat simulasi merupakan bagian dari pengujian.

1. Saat koneksi database putus, health dan registrasi harus memberi HTTP
   503 tanpa penulisan. Setelah tersambung kembali, permintaan dengan
   kunci yang sama harus memperoleh nomor pertama tanpa restart server.
2. Perantara HTTP membuang respons setelah registrasi kedua selesai.
   Pengiriman ulang harus mengembalikan ID dan nomor yang sama. Jumlah
   surat, kunci permintaan dan audit registrasi harus tetap dua.
3. Lonjakan 200 permintaan diikuti delapan gelombang sepuluh akun pada
   menit pertama dan 15 gelombang per menit berikutnya. Pola ini menjaga
   beban di bawah batas per IP. Setiap gelombang memeriksa data tenant.
4. Setelah tiap menit, koneksi aktif dan antrean pool harus kembali nol.
   Runner meminta garbage collection hanya pada server uji, lalu mengukur
   heap JavaScript. Pertumbuhan 16 MiB atau lebih dari akhir menit pertama
   ke akhir tes dianggap sinyal investigasi. Ambang ini adalah asumsi
   pengujian lokal. Sampel singkat tidak menyingkirkan kebocoran jangka
   panjang atau pertumbuhan memori native.
5. Pemeriksaan SQL akhir mencocokkan registrasi, nomor unik dan berurutan
   per tenant, kunci permintaan dan audit. Tiga menit menghasilkan 60
   registrasi termasuk dua dari simulasi gangguan.

Uji ini tidak menghentikan PostgreSQL atau menguji pemulihan dari kerusakan
disk, failover lintas mesin, maupun perantara HTTPS produksi.

## Fase 25 — simulasi kehilangan database dan lampiran

Jalankan `npm run test:recovery` dari akar repositori dengan dependensi
proyek, Python 3.9+, Docker aktif dan image postgres:16-alpine. Runner
memakai dua cluster PostgreSQL sementara secara bergantian. Kredensial,
port loopback dan direktori kerja dibuat khusus untuk simulasi.

- Server sumber membuat satu surat dan satu PDF berbeda di setiap tenant
  main dan beta. Dua tenant memakai nama berkas yang sama. Server berhenti
  sebelum pencadangan. Tes juga menyiapkan sesi aktif, undangan admin,
  token reset dan log berusia empat bulan.
- Salinan arsip dengan dump rusak, lampiran rusak atau checksum dump hilang
  harus ditolak sebelum database atau direktori tujuan dibuat.
- Container sumber dihentikan dan direktori lampiran asli dipindahkan
  keluar dari aplikasi. Pemulihan memakai database baru dan lampiran dari
  arsip. Runner membandingkan isi tabel bisnis utama, memeriksa jumlah
  baris tabel lainnya dan memverifikasi bahwa data akses sementara kosong.
- Tugas retensi membersihkan audit kedaluwarsa. Migrasi mengembalikan
  izin database sebelum server dibuka dengan role web terbatas. API harus
  menolak sesi lama, menerima login baru, mengembalikan PDF milik tenant
  yang benar dan menolak pembacaan lintas tenant. Pengiriman ulang kunci
  registrasi lama harus mengembalikan nomor pertama dan registrasi baru
  harus memperoleh nomor kedua.
- Untuk memeriksa aturan retensi backup dan log lokal, jalankan
  `python3 -B -m unittest discover -s tests -p 'test_*.py'`.

Pengukuran dimulai setelah sumber tidak tersedia, sebelum membuat cluster
pemulihan. Durasi mencakup restore lokal, pembandingan data, pembersihan
audit, migrasi, startup dan uji fungsi. Pengadaan VPS, pengunduhan arsip
jarak jauh, pemulihan kunci MFA, DNS dan TLS berada di luar simulasi.
Jangan gunakan runner ini untuk pemulihan produksi. Gunakan
[panduan operasi](production.md) dan arsip tepercaya. Checksum mendeteksi
perubahan terhadap manifest. Simpan manifest dan backup di lokasi dengan
kontrol akses yang terpisah dari server aplikasi.

## Fase 28 — uji Compose dengan image kandidat

Setelah membangun dan mengaudit kedua image lokal, jalankan perintah ini
dari checkout terpercaya dengan Docker Compose v2. Ganti kedua tag dengan
image yang baru diperiksa.

```sh
python3 -B tests/release_smoke.py --image TAG_APP --postgres TAG_POSTGRES
```

Skrip membuat proyek acak dan memakai konfigurasi sintetis, port loopback
serta volume baru. Skrip menguji migrasi, akses tulis lampiran, UID web,
kesehatan API dan restart PostgreSQL pada volume uji yang sama. Pada akhir
tes, skrip menghentikan proyek tersebut dan menghapus volume khusus tes.
Jangan gunakan file Compose dengan volume eksternal atau nama volume tetap.
Uji upgrade produksi pada salinan data dan periksa perbedaan collation,
ekstensi serta kompatibilitas data sebelum memakai image baru di VPS.

## Fase 32 — verifikasi ketahanan dan pemulihan terenkripsi

Jalankan kedua perintah berikut secara berurutan di lingkungan uji lokal
dengan Docker dan GnuPG. Pisahkan pekerjaan build dan backup dari pengukuran
dasar jika ingin membandingkan latensi antarversi.

```sh
npm run test:stability -- --minutes 15
npm run test:recovery -- --encrypted
```

Untuk 15 menit, harapkan 200 respons pada lonjakan awal dan 2.180
permintaan berkala. Pastikan pemeriksaan akhir SQL menyatakan 240
penerbitan, termasuk dua yang digunakan dalam simulasi gangguan. Catat
P95 per menit, bukan rata-rata persentil. Bandingkan puncak latensi
dengan `slowGroups` di [log performa](performance.md) dan catatan aktivitas
host pada jam yang sama. Jendela log server dimulai sebelum simulasi,
sehingga tidak persis sejajar dengan menit uji klien.

Simulasi terenkripsi memakai kunci sementara dan salinan eksternal tiruan.
Kedua salinan dipulihkan secara mandiri. Pengujian akhir menggunakan
salinan eksternal di klaster baru. Jangan menganggapnya sebagai verifikasi
atas kunci, lokasi penyimpanan atau backup produksi.

Uji Compose juga memeriksa batas log nyata pada keempat layanan dan umur
audit pada database uji. Pemeriksaan ini tidak menguji cron host.
Ikuti [petunjuk audit umur log](audit.md) untuk validasi setelah instalasi.

## Fase 33 — tombol dan hak akses

Kelompok browser menjalankan workflow, mobile, lalu roleButtons dalam satu
database sementara. Jalankan dengan `npm run test:e2e -- --suite browser`.
Gunakan [checklist penerimaan bisnis](uat.md) untuk mencatat hasil manual.

- Workflow menguji draf sampai pembatalan, unduhan, ekspor, detail audit
  dan logout. Detail audit menggunakan klik yang diteruskan ke baris tabel.
- Mobile menunggu halaman selesai dimuat sebelum memeriksa lebar dokumen
  pada 1440, 1024, 390 dan 320 piksel. Uji ini juga memeriksa fokus keyboard,
  dialog detail dan pemulihan dari halaman offline.
- RoleButtons memeriksa menu dan tombol untuk operator dengan SUPER_ADMIN,
  ADMIN_GA_HRD, STAFF, AUDITOR dan STAFF yang hanya memiliki letter:create.
  Pengujian membandingkan akses laporan, ekspor, master dan penerbitan.
  Pada formulir, tanggal kosong, perihal pendek dan pengirim kosong harus
  menghasilkan pesan tanpa POST surat. Satu respons master disimulasikan
  tanpa jenis surat untuk menguji keadaan kosong tanpa mengubah database.
- Kelompok access dan tenants memeriksa otorisasi di server, termasuk
  permintaan langsung di luar hak role dan lintas perusahaan.

Pemeriksaan statis pada fase ini mencakup 128 elemen button dalam sumber
TSX. Sebanyak 113 memiliki onClick sendiri, 14 meneruskan submit ke
formulir dan satu memakai aksi baris audit. Jumlah elemen sumber berbeda
dari jumlah kontrol yang ditampilkan per role dan per perangkat.

## Fase 34 — koneksi lambat dan transaksi berulang

Jalankan `npm run test:e2e -- --suite browser` dengan Playwright dan
Chromium. Setelah workflow, mobile dan roleButtons, slowLogin menahan
respons master sampai pesan koneksi lambat muncul, menyimulasikan 503,
lalu meneruskan pembacaan berikutnya ke server. Tes memeriksa bahwa
kredensial hanya dikirim sekali, menu belum terbuka saat data belum siap,
dan 401 sesudah reload menghapus sesi lokal. Simulasi ini menggunakan
intersepsi HTTP lokal. Kecepatan jaringan pengguna tidak diukur.

Workflow memanggil klik dua kali berurutan pada simpan draf, penerbitan
dan konfirmasi pembatalan. Setiap aksi harus mengirim tepat satu POST.
Tes unit di `tests/phase34.test.ts` mencakup batas waktu, pembatalan
oleh pemanggil dan pelepasan kunci setelah sukses atau gagal.

Di build produksi, sesi baru tidak meminta daftar demo. Profil dan data
master dimuat paralel. Pembacaan master memakai satu transaksi tenant
dengan isolasi repeatable read. Profil memakai transaksi terpisah.
Tanpa menghitung autentikasi dan lookup tenant, ini mengurangi transaksi
pembacaan data untuk kedua endpoint dari delapan menjadi dua. Jangan
menyimpulkan persentase percepatan dari jumlah transaksi saja.

Setelah 2,5 detik memuat profil, antarmuka menampilkan pesan koneksi lambat.
Batas waktu klien apiRequest adalah 30 detik untuk baca dan pratinjau,
45 detik untuk perubahan, serta 120 detik untuk FormData. Klik ganda untuk
metode dan URL tulis yang sama dibatasi selama permintaan masih berjalan
pada sesi dan tab yang sama. Aktivasi serta pemulihan sandi memakai kunci
per endpoint. Permintaan tulis tidak diulang otomatis. Bila respons hilang,
periksa arsip atau status terakhir sebelum mencoba kembali. Pembatalan di
browser tidak menjamin transaksi database dibatalkan.
