# Fase 16 — pengukuran lokal

Jalankan `python3 tests/run_integrity.py --scale` dari akar proyek setelah memasang dependensi. Gunakan Docker, image postgres:16-alpine, Python 3 dan Node.js. Skrip membuat PostgreSQL sementara dan salinan server di loopback. Data uji tidak memakai kredensial produksi. Jalankan `python3 tests/run_integrity.py` tanpa opsi untuk regresi transaksi terpisah.

Setiap tenant memiliki satu akun dan 1.000 surat sintetis tahun 2026. Sesi dibuat sebelum pengukuran. Lima permintaan pemanasan mendahului gelombang permintaan paralel. Latensi mencakup HTTP lokal dan pembacaan JSON. P95 memakai peringkat terdekat ke atas. Angka berikut adalah satu pengukuran awal dan satu pengukuran akhir. Urutan gelombang dapat memengaruhi cache.

| Permintaan | Paralel | P95 awal | P95 akhir |
|---|---:|---:|---:|
| Dashboard | 100 | 965 ms | 368 ms |
| Pencarian Agenda 99 | 100 | 495 ms | 387 ms |
| Daftar surat | 50 | 197 ms | 167 ms |
| Laporan lengkap | 10 | 186 ms | 215 ms |
| Laporan ringkas untuk UI | 10 | — | 92 ms |

Untuk 1.000 surat tenant utama, ukuran JSON daftar laporan turun dari 1.698.688 ke 613.688 byte. Baris ekspor agenda kedua format dibandingkan secara mendalam. Pembuatan CSV memerlukan 3 ms dan Excel 48 ms di Node.js, tanpa waktu unduh browser.

Pool tetap 10 koneksi. Puncak antrean yang teramati turun dari 313 ke 90 permintaan koneksi. RSS puncak proses server teramati 287 dan 270 MiB dengan sampling 20 ms. Gelombang akhir mencakup satu uji tambahan untuk laporan ringkas. Jangan gunakan angka ini sebagai jaminan kapasitas VPS.

Jalankan migrasi biasa selama jendela pemeliharaan agar indeks tenant_letter_order dan tenant_attachment_letter terbentuk. Pantau ruang disk dan waktu pembuatan indeks. Uji ulang dengan distribusi tenant tidak merata, penulisan bersamaan dan beban berkepanjangan di staging. Laporan masih memuat seluruh hasil filter dan pencarian substring masih memindai data dalam cakupan tenant.

## Fase 22 — uji kapasitas API multi-tenant

Jalankan `npm run test:capacity` dengan Docker aktif dan image postgres:16-alpine.
Uji ini menggunakan database sementara di memori Docker (batas tmpfs 768 MiB),
100 tenant, 100.000 surat tahun 2026 dan dua akun admin sintetis per tenant.
Proses Node dan klien berjalan di host, melalui loopback. Endpoint pengukur
hanya ditambahkan ke salinan server sementara.

Setiap akun aktif mengirim satu permintaan pada awal gelombang. Gelombang
50, 100 dan 200 akun mencakup 25, 50 dan 100 tenant. Sebanyak 30% membuka
dashboard, 40% membaca daftar, 20% mencari dan 10% mendaftarkan surat
tahun 2027 agar total surat 2026 tetap dapat diperiksa. Sesi dibuat lebih
dulu. Ada jeda 61 detik sebelum gelombang terakhir untuk menghormati batas
300 permintaan per menit per IP. Tes gagal bila ada kesalahan HTTP,
respons tidak sesuai, data lintas tenant atau nomor ganda dalam satu tenant.

- p50, p95 dan p99 dalam milidetik mencakup HTTP dan pembacaan JSON untuk
  permintaan berhasil. Periksa juga errors dan jumlah keberhasilan.
- successPerSec mengukur jumlah sukses dibagi durasi gelombang.
- cpuPct adalah waktu CPU proses server dibagi waktu nyata. 100% setara satu
  inti. rssMiB dan queued adalah puncak memori proses dan jumlah pemohon
  koneksi yang menunggu, disampel setiap 20 ms.
- Pengukuran tidak menghitung CPU dan RAM PostgreSQL, Docker, klien atau
  sistem operasi. Gelombang singkat tidak mengukur pengguna aktif berkelanjutan,
  login bersamaan, kecepatan jaringan publik, TLS, atau kapasitas disk.
  Ulangi pada mesin uji sekelas VPS dengan penyimpanan persisten dan pantau
  PostgreSQL sebelum menentukan kapasitas produksi.

### Hasil lokal 30 Desember 2026

| Uji | Akun | Sukses | p50 ms | p95 ms | p99 ms | Sukses/detik | CPU Node | RSS MiB | Antrean puncak |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| A | 50 | 50 | 7060 | 9121 | 9160 | 5 | 13% | 144 | 40 |
| A | 100 | 100 | 11570 | 13945 | 15126 | 6 | 10% | 100 | 90 |
| A | 200 | 173 | 23404 | 39485 | 40980 | 4 | 6% | 100 | 190 |
| B | 50 | 50 | 4705 | 5748 | 5771 | 9 | 20% | 129 | 40 |
| B | 100 | 100 | 2947 | 5666 | 6103 | 16 | 19% | 146 | 90 |
| B | 200 | 182 | 21048 | 29341 | 29506 | 6 | 9% | 101 | 172 |

Kedua uji gagal di 200 akun. Dalam A, semua 20 registrasi menerima HTTP 503
dengan log connection_unavailable. Empat permintaan daftar dan tiga pencarian
menerima HTTP 500. Dalam B, klien mencatat 18 kegagalan fetch tanpa respons
HTTP. Penyebab jaringan dan status akhir transaksi untuk kegagalan tersebut
belum dapat dipastikan. Setelah uji B, pencatatan diperluas untuk menyertakan
kode penyebab fetch bila tersedia.

Host pengujian sedang sangat sibuk. Pool 10 koneksi memiliki antrean panjang
dan p95 sudah melampaui lima detik pada 50 akun di kedua uji. Belum ada
kapasitas produksi yang dapat dijamin dari angka ini. Untuk uji staging
awal gunakan kandidat 4 vCPU dan 8 GiB RAM dengan SSD, lalu ukur durasi
tunggu pool, aktivitas PostgreSQL, I/O dan latensi per endpoint. Ini usulan
mesin pembanding, bukan hasil perhitungan kebutuhan minimum. Bandingkan
dengan 2 vCPU dan 4 GiB pada beban identik. Sebagai target uji awal,
gunakan p95 di bawah dua detik dan nol kesalahan sebelum menaikkan beban.
Pastikan setiap penulisan yang gagal di sisi klien dicocokkan dengan arsip
dan kunci idempotensi sebelum mengulangnya.

## Fase 23 — pembatasan pembacaan dan optimasi kueri

Jalankan migrasi saat jendela pemeliharaan untuk membuat indeks
`tenant_dashboard_totals`. Pembentukan indeks memakai ruang tambahan dan
dapat menahan penulisan selama pembuatan. Kueri sesi sekarang mengambil
profil akun saat menyegarkan sesi dengan pasangan tenant dan UID.
Daftar mengambil relasi master lewat JOIN. Pencarian menghitung hasil
dengan fungsi jendela dan menghitung ulang jika halaman di luar rentang.

Dengan pool 10 koneksi, setiap proses menerima hingga delapan pembacaan
berat sekaligus untuk dashboard, daftar dan laporan. Sisanya menunggu FIFO
sebelum lookup tenant, maksimal 256 permintaan atau 15 detik. Registrasi
dan penerbitan draf tidak masuk antrean baca. Pool tetap dipakai bersama
semua endpoint. Batas ini tidak menjamin koneksi khusus untuk penulisan.
HTTP 503 menandakan layanan sibuk. Periksa status transaksi sebelum
mengirim ulang. Jangan mengulangi registrasi otomatis dengan kunci baru.

Pengukuran ulang pada Mac yang bebannya lebih ringan menggunakan
`npm run test:capacity`. Durasi p95 diukur dari klien termasuk waktu
menunggu di aplikasi. Kolom antrean hanya mengukur pool PostgreSQL.

| Konfigurasi | p95 50 | p95 100 | p95 200 | Sukses 200 | Antrean pool puncak 200 |
|---|---:|---:|---:|---:|---:|
| Sebelum perubahan | 216 ms | 318 ms | 628 ms | 200 | 190 |
| Batas 8, uji pertama | 238 ms | 327 ms | 763 ms | 200 | 18 |
| Eksperimen batas 9 | 167 ms | 225 ms | 374 ms | 136 | 0 |
| Batas 8, uji ulang | 253 ms | 370 ms | 709 ms | 200 | 18 |

Konfigurasi akhir memakai batas delapan. Dua uji masing-masing meloloskan
350 permintaan termasuk 35 registrasi. Pada uji ulang server mencatat
seluruh 200 permintaan gelombang terakhir. Antrean pool berkurang sekitar
91% dengan tambahan waktu tunggu di aplikasi. P95 masih lebih tinggi
daripada pembanding lokal. Pada eksperimen batas sembilan, 64 koneksi
mengalami ECONNRESET. P95 hanya mencakup respons berhasil dan penyebab
reset belum terbukti. Penghitung received ditambahkan setelah eksperimen.

Uji terpisah dengan `python3 tests/run_integrity.py --scale` memverifikasi
agregasi dashboard, isolasi tenant dan konsistensi data ekspor. P95 untuk
100 dashboard adalah 500 ms, 100 pencarian 386 ms dan 50 daftar 93 ms.
Ulangi di staging dengan trafik berkelanjutan dan ukur waktu tunggu aplikasi
serta pool sebelum menetapkan kapasitas VPS.

## Fase 24 — simulasi gangguan lokal

Dua eksekusi [uji stabilitas](testing.md) dengan periode beban tiga menit
per eksekusi pada 30 Desember 2026. Eksekusi kedua menambahkan pemeriksaan
SQL akhir. Sebagian durasi kedua uji saling tumpang tindih di host yang sama
dengan server dan database terpisah.

| Ukuran | A | B |
|---|---:|---:|
| Lonjakan berhasil | 200/200 | 200/200 |
| P95 lonjakan | 946 ms | 1057 ms |
| Beban berkala berhasil | 380/380 | 380/380 |
| P95 per menit | 374 / 195 / 104 ms | 148 / 144 / 81 ms |
| Heap setelah GC menit 1 → 3 | 35,1 → 33,1 MiB | 35,1 → 34,4 MiB |
| RSS puncak server | 257 MiB | 255 MiB |
| Cek kesehatan, registrasi ulang dan verifikasi setelah koneksi pulih | 46 ms | 45 ms |

Kedua uji memulihkan respons yang hilang tanpa nomor atau audit ganda.
Pemeriksaan SQL pada B mencocokkan 60 registrasi beserta urutan nomor,
kunci permintaan dan audit. Durasi pemulihan dihitung mulai setelah jalur
TCP dibuka kembali. Angka ini tidak mencakup waktu gangguan.

## Fase 29 — pemuatan halaman dan penerbitan serentak

Dengan `npm run build`, JavaScript utama turun dari 564,52 kB menjadi
413,18 kB (126,55 kB gzip). Sembilan halaman dimuat saat pertama dibuka.
Ukuran ini hanya mengukur berkas utama, bukan waktu login atau total transfer
seluruh halaman. Saat memperbarui versi, pertahankan aset versi sebelumnya
selama masa transisi agar tab lama masih dapat memuat halaman.

Setelah dua gelombang campuran fase 22, `npm run test:capacity` mengirim
40 POST secara serentak dari empat akun. Dua tenant masing-masing menerbitkan
20 surat dengan departemen, jenis dan tahun yang sama di dalam tenant.
Setiap permintaan memakai kunci idempotensi berbeda. Pengujian memeriksa
tenant dan nomor pada respons, kemudian mencocokkan 75 penerbitan dengan
urutan per tenant mulai dari satu, catatan permintaan dan audit di PostgreSQL.
Batas waktu pengisian data adalah 900 detik di luar pengukuran API.

Nilai peakConnections adalah puncak koneksi pool yang sedang dipakai server
dalam sampel setiap 20 ms. Nilai queued menghitung permintaan yang menunggu
koneksi pada puncaknya. CPU dan RSS hanya mencakup proses Node server.

### Pengukuran lokal 31 Desember 2026

| Gelombang | Sukses | P95 ms | CPU server | RSS MiB | Koneksi aktif puncak | Antrean puncak |
|---|---:|---:|---:|---:|---:|---:|
| 50 akun | 50/50 | 928 | 83% | 163 | 10 | 3 |
| 100 akun | 100/100 | 1589 | 52% | 169 | 10 | 8 |
| 4 akun menerbitkan serentak | 40/40 | 1654 | 34% | 177 | 10 | 30 |
| 200 akun | 200/200 | 10800 | 21% | 122 | 10 | 18 |

Pada pengulangan terakhir, SQL memverifikasi 75 penerbitan. Sebelumnya,
36 dari 200 koneksi mengalami ECONNRESET sebelum tercatat oleh API.
Pada percobaan lain, 3 dari 50 dan 13 dari 100 permintaan menerima HTTP
503 saat membaca, sementara 40 penerbitan berhasil. Pengujian awal berhenti
pada kegagalan sebelum verifikasi SQL. Skrip kini mencoba pemeriksaan SQL
meski klien keluar dengan kode gagal dan tetap melaporkan kegagalan.

Beban host berubah selama pengukuran. Penyebab kegagalan belum terisolasi.
Ulangi di staging terisolasi dengan pemantauan CPU host, I/O PostgreSQL,
antrean koneksi dan log HTTP sebelum menetapkan kapasitas 200 akun.

## Fase 30 — antrean permintaan dan waktu tunggu

Jalankan `npm run test:capacity` dari akar proyek. Runner menggunakan Docker
dan database sekali pakai. Jangan menjalankan berkas SQL uji pada produksi.

Dengan pool 10, middleware menerima maksimal 10 permintaan aktif gabungan
untuk dashboard, daftar, laporan, pembuatan surat dan penerbitan draf.
Pembacaan berat tetap dibatasi delapan. Dua slot sisanya tersedia untuk
penulisan. Jika kedua antrean terisi, penulisan mendapat prioritas hingga
jatahnya terisi, kemudian giliran bergantian. Penulis dapat memakai slot
yang sedang kosong. Urutan FIFO berlaku di masing-masing antrean.
Pembatasan ini berlaku per proses. Endpoint lainnya memakai pool yang sama.
Slot mengukur permintaan HTTP aktif, bukan koneksi PostgreSQL yang dicadangkan.

Masing-masing antrean menampung hingga 256 permintaan selama maksimal 15
detik sebelum mengembalikan HTTP 503 dan Retry-After 2 detik. Permintaan
yang masih mengantre belum mengambil koneksi database. Jika koneksi klien
putus setelah pemrosesan dimulai, transaksi dapat tetap selesai. Periksa
hasil penerbitan dan gunakan kunci idempotensi yang sama saat mencoba kembali.

Pemeriksaan tenant aktif dengan FOR SHARE sekaligus menetapkan ID tenant
lokal transaksi. Peran runtime tetap diaktifkan sebelum akses data bisnis.
Ini menghemat satu perjalanan ke PostgreSQL per transaksi terbatas.
Runner mencatat EXPLAIN ANALYZE untuk tiga contoh kueri di bawah RLS
sebelum mengukur gelombang. Kueri contoh tidak mencakup seluruh pekerjaan
endpoint dan dapat menghangatkan cache tenant utama.

Kolom readWait95 dan writeWait95 mengukur P95 milidetik yang dihabiskan
di middleware sebelum permintaan diteruskan, hanya untuk permintaan yang
lolos. Nilai queued adalah sampel puncak antrean pool PostgreSQL. Periksa
received dan success bersama latensi untuk mengenali permintaan yang
tidak sampai ke middleware dan respons yang gagal.

### Hasil lokal 31 Desember 2026

| Uji | P95 50 akun | P95 100 akun | P95 40 POST | P95 200 akun | Sukses 200 akun | Verifikasi SQL |
|---|---:|---:|---:|---:|---:|---:|
| A | 1067 ms | 1338 ms | 2973 ms | 1834 ms | 180/200 | 71/75 |
| B | 719 ms | 761 ms | 628 ms | 1145 ms | 200/200 | 75/75 |
| C | 767 ms | 846 ms | 570 ms | 9101 ms | 200/200 | 75/75 |

Uji A gagal. Ada 20 ECONNRESET sebelum pencatatan API dan hanya 71
penerbitan yang cocok dengan audit, nomor dan kunci permintaan.
P95 hanya mencakup permintaan berhasil. Batas antrean TCP host 128
belum membuktikan penyebab kegagalan. Tidak ada retry otomatis.

Pengukuran antrean HTTP ditambahkan setelah A. Pada gelombang 200 akun,
P95 waktu tunggu baca/tulis masing-masing 1044/268 ms (B) dan
8726/2970 ms (C). Sampel antrean pool mencapai nol pada ketiga uji.
Permintaan tetap menunggu di aplikasi. Jangan menjumlahkan P95 dua
distribusi. Tiga contoh kueri untuk daftar, agregasi dashboard dan
pencarian masing-masing memerlukan 0,31–0,48 ms, 1,75–3,76 ms dan
3,68–4,04 ms sebelum beban. PostgreSQL memakai tenant_letter_order
untuk daftar dan letters_tenant_idx untuk dua contoh lainnya.

Target P95 di bawah 3 detik pada 200 akun belum konsisten. Ulangi pada
host staging terisolasi dengan pembangkit beban terpisah. Ukur jeda
event loop, waktu transaksi dan koneksi TCP yang gagal sebelum mengubah
ukuran pool atau timeout. Jangan menganggap hasil B sebagai jaminan.

## Fase 31 — diagnosis performa

Server mengirim ringkasan JSON `api_performance` ke stdout setiap 60 detik
jika ada aktivitas dan saat server ditutup secara normal. Setiap proses
memiliki penghitung sendiri. Tidak ada endpoint metrik, penyimpanan baru
atau pengiriman email. Gunakan konfigurasi Compose yang sama dengan layanan
saat membaca log. Contoh untuk operator di host aplikasi

```sh
docker compose --env-file "$HOME/.config/nosurat/production.env" logs --no-log-prefix --since 15m app | grep '"msg":"api_performance"'
```

- `routes` memakai metode dan pola rute Express. Permintaan yang berhenti
  sebelum pencocokan rute dapat masuk `unmatched`. Log ini tidak menyertakan
  URL mentah, token, identitas akun, slug tenant, teks SQL atau parameternya.
- `duration` diukur dari awal middleware API sampai respons selesai atau
  terputus. `admission` mengukur waktu menuju keputusan antrean termasuk
  penolakan. `p95UpperMs` adalah batas atas P95 dari histogram tetap,
  dibatasi maksimum terukur. Nilai kosong berarti tidak ada sampel.
  Jangan menjumlahkan atau merata-ratakan persentil.
- `full` dan `timeout` menghitung respons 503 akibat antrean penuh dan
  waktu tunggu habis. `other503` mencakup gangguan database maupun penyebab
  lainnya. Periksa log kesehatan dan `queries` dalam interval yang sama.
  `other5xx` menghitung kegagalan server lainnya.
- `queries` mengelompokkan perintah pg standar menurut kata kerja SQL.
  `slow` menghitung durasi minimal 500 ms sejak pemanggilan klien sampai
  hasil atau kesalahan, termasuk komunikasi jaringan. `failed` menghitung
  kegagalan. Ini bukan pengukuran waktu eksekusi internal PostgreSQL.
  Periksa rencana kueri pada replika uji sebelum mengubah indeks.
- `peakBusy` dan `peakWaiting` adalah puncak pool yang disampel tiap 250 ms.
  Jika admission tinggi dengan peakWaiting rendah, periksa durasi transaksi,
  slot aktif dan beban host sebelum memperbesar pool. `loopP95Ms` dan
  `loopMaxMs` mengukur jeda event loop dengan resolusi 20 ms. `rssMiB`
  adalah memori proses pada akhir interval.
- `accepted` mencakup semua koneksi TCP yang diterima server termasuk aset
  statis. `socketErrors` menghitung socket yang melaporkan error dan
  `aborted` menghitung respons API yang ditutup sebelum selesai. Satu
  koneksi bisa menangani banyak permintaan. Koneksi yang gagal sebelum
  diterima harus diperiksa melalui klien, reverse proxy dan host.

Ringkasan memakai rotasi stdout Docker yang sudah ada (3 berkas 10 MB).
Rotasi ukuran tidak menjamin penghapusan berdasarkan umur. Saat menyiapkan
host, pastikan kebijakan log Docker dan kolektor membatasi usia maksimum
tiga bulan. Jadwal pemeriksaan VPS 30 menit dan email harian tetap terpisah.

### Uji lokal 31 Desember 2026

Jalankan `npm run test:stability -- --minutes 3` dengan Docker lokal.
Gelombang awal 200/200 berhasil dengan P95 2700 ms. Beban lanjutan
80/80, 150/150 dan 150/150 berhasil dengan P95 masing-masing 302,
1017 dan 985 ms. SQL memverifikasi 60 penerbitan. Dua respons 503
terpisah berasal dari simulasi putus database, dengan pemulihan 115 ms
setelah sambungan dibuka kembali. Respons hilang dapat diminta kembali
memakai kunci yang sama tanpa audit ganda.

Dua SELECT melampaui 500 ms dengan maksimum 634 ms. Puncak antrean
pool dalam sampel nol, jeda event loop maksimum 159 ms dan RSS puncak
248 MiB. Heap setelah GC dari menit pertama ke ketiga turun dari 35,3
menjadi 34,3 MiB. Satu uji singkat belum membuktikan stabilitas jangka
panjang maupun kapasitas VPS. Uji ini mendahului perbaikan label rute
untuk kegagalan sebelum routing, yang diverifikasi dengan tes Node.

## Fase 32 — diagnosis operasi PostgreSQL lambat

`slowGroups` memisahkan operasi dengan durasi di sisi klien minimal 500 ms.
Nama kelompok terdiri dari jenis perintah dan label tetap, misalnya
`SELECT.tenantLookup`, `SELECT.tenantLock`, `SELECT.letterSearch`,
`SELECT.letterSummary` dan `UPDATE.session`. Setiap kelompok berisi
jumlah, batas atas P95 dan durasi maksimum operasi lambat di interval itu.
Pengelompokan memeriksa pola perintah tanpa menyimpan SQL di log. Pola
yang tidak dikenal masuk `other`. Kueri dengan beberapa tabel bisa masuk
ke kelompok pertama yang cocok. Kelompok ini tidak mengidentifikasi tenant.

Bandingkan jumlah sampel dan waktu maksimum antarjenis operasi. Jika
BEGIN, COMMIT, pembacaan dan pembaruan sama-sama melambat, periksa
penjadwalan CPU, I/O, jaringan dan statistik tunggu PostgreSQL sebelum
mengubah indeks. Jika latensi terkonsentrasi di pencarian, periksa rencana
eksekusi dengan distribusi surat yang mewakili tenant terbesar.

### Hasil lokal 31 Desember 2026, durasi 15 menit

Satu lonjakan 200 akun berhasil 200/200 dengan P95 1.924 ms. Selanjutnya
2.180/2.180 permintaan berkala berhasil. Uji ini tidak mempertahankan
200 permintaan serentak sepanjang 15 menit. SQL memverifikasi 240
penerbitan beserta urutan per tenant, kunci permintaan dan audit.

| Menit | P95 per menit dalam ms, berurutan |
|---|---|
| 1–5 | 114, 634, 449, 4808, 1371 |
| 6–10 | 273, 277, 86, 193, 97 |
| 11–15 | 124, 93, 105, 103, 83 |

Proses Node mencapai RSS 198 MiB. Heap setelah GC berubah dari 35,3
menjadi 33,7 MiB antara menit pertama dan menit terakhir. Jeda event loop
maksimum 224 ms. Tidak ada antrean pool yang tertangkap dalam sampel.
Dua HTTP 503 berasal dari simulasi gangguan database. Setelah koneksi
dibuka, verifikasi pemulihan membutuhkan 192 ms. Pengiriman ulang setelah
respons hilang mengembalikan ID dan nomor awal tanpa audit ganda.

Tercatat 46 operasi pg minimal 500 ms, maksimum 3.244 ms. Kelompok
terbanyak adalah pencarian tenant (12), pembaruan sesi (6) dan pembacaan
surat (6). BEGIN dan COMMIT juga melambat. Build Docker dan uji pemulihan
berjalan di mesin yang sama selama sebagian pengukuran, termasuk pada
menit keempat. Data ini tidak membuktikan penyebab tunggal. Sasaran P95
di bawah tiga detik terlewati pada menit keempat. Verifikasi ulang dengan
pembangkit beban terpisah pada staging.
