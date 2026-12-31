# Keputusan rilis No Surat

## Fase 35 — kandidat 1.0.0-rc.1

**NO-GO produksi sampai bukti host dan UAT tersedia.** Gunakan
[verifikasi kandidat](../README.md) untuk memeriksa kode dan image secara
lokal, lalu [checklist host](#sebelum-membuka-trafik-produksi) dan
[panduan operasi](production.md) pada lingkungan tujuan. Periksa ulang
image yang benar-benar dipakai Compose sebelum membuka trafik.
Hasil fase sebelumnya adalah catatan historis untuk perbandingan.

### Verifikasi lokal 31 Desember 2026

`npm run verify:rc` lulus dalam 805 detik pada Node 24.15.0. Pemeriksaan
meliputi 48 tes Node, 31 tes Python, seluruh enam kelompok E2E, pemulihan
terenkripsi dua tenant dan uji Compose setelah restart PostgreSQL. Simulasi
pemulihan selesai dalam 13,85 detik termasuk verifikasi fungsi. Pengujian
ini tidak menyertakan opsi beban berkelanjutan atau email produksi.

Trivy tidak melaporkan HIGH atau CRITICAL pada lockfile, image aplikasi
`569bb45da4a3` dan image PostgreSQL `b3a2e97eab13`. Masa dukungan Alpine
3.25 belum tercantum di daftar Trivy. Tinjau pula peringatan dependensi
transitif @esbuild-kit/core-utils, @esbuild-kit/esm-loader dan node-domexception
saat memperbarui paket induk.

Dua interval uji mencatat waktu maksimum POST /api/users sebesar 26.345
dan 24.397 ms. Jeda event loop maksimum pada interval pertama mencapai
2.703 ms. Ukur kembali di staging terisolasi sebelum persetujuan, termasuk
latensi login dan transaksi admin. Hasil fungsional tidak menjamin SLA.

## Hasil lokal Fase 27 sebelum remediasi

| Pemeriksaan | Bukti |
|---|---|
| Konfigurasi lokal | .env.production berada di direktori proyek, mode 0644. Git mengabaikannya. Isinya tidak dibaca oleh pemeriksaan repositori. |
| Kandidat Git | Tidak ditemukan berkas kunci atau arsip sensitif dengan nama yang diperiksa, maupun kecocokan pola kunci privat dan token yang diperiksa. |
| Compose | Template berhasil dirender dengan nilai sintetis. Pemeriksaan isolasi container dan pemisahan konfigurasi lulus. |
| Lint dan build | Lulus pada salinan sumber tanpa file env. Vite memperingatkan ukuran berkas utama 564,51 kB. |
| Regresi | 37 tes TypeScript dan 20 tes Python lulus. |
| Pemulihan terenkripsi | Fase 26 menguji dua tenant pada penyimpanan simulasi. Belum ada bukti restore dari mount di luar VPS. |
| Kesiapan host | DNS, TLS, keamanan host, email, cron, mount dan performa staging belum diverifikasi. |

## Pemeriksaan otomatis Fase 28

Untuk checkout baru dengan Python 3 dan Git, periksa hook yang sudah ada
sebelum mengaktifkan hook proyek. Pengaturan berlaku hanya untuk repo ini.

```sh
git config --local core.hooksPath .githooks
git hook run pre-commit
```

Hook memeriksa blob pada index Git serta spasi bermasalah. Pemeriksaan
mencakup pola kunci privat, beberapa format token dan penugasan variabel
sensitif gaya dotenv. Hook tetap memeriksa versi staging ketika salinan
kerja sudah diubah. Gunakan pemeriksaan rilis kembali di mesin rilis,
karena hook lokal tidak menjamin semua commit sudah diperiksa.

### Sebelum menyiapkan rilis

- [x] File konfigurasi lokal dipisahkan dari direktori rilis dengan mode 0600.
- [ ] Evaluasi akses sebelumnya dan rotasi rahasia bila ada indikasi paparan. Jangan menghapus atau mengganti kunci MFA dan backup tanpa rencana pemulihan.
- [ ] Jalankan perintah berikut dari checkout Git kandidat rilis. Catat revisi dan hasil. Periksa pula perubahan belum tercatat sebelum menetapkan revisi final.

```sh
npm run check:release
npm run lint
npm run build
node --import tsx --test tests/*.test.*
python3 -B -m unittest discover -s tests -p 'test_*.py'
```

Pemeriksaan lokal keluar dengan kode 1 jika ada temuan atau pemeriksaan gagal.
Pemindai terbatas pada nama berkas dan beberapa pola kunci privat, token GitHub
serta ID akses AWS dalam berkas kerja kandidat Git. Riwayat Git, file yang
diabaikan dan direktori memory tidak dipindai. Pemeriksaan tidak menilai
entropi, validitas atau kepemilikan kredensial. Render Compose memakai nilai
acak dalam proses terpisah. Tidak ada container yang dijalankan oleh perintah ini.

- [ ] Jalankan [regresi E2E, stabilitas dan pemulihan](testing.md) pada kandidat final. Uji beban pada staging yang sekelas VPS. Catat latensi, tingkat kegagalan dan perilaku saat terjadi gangguan.
- [ ] Catat hasil pemeriksaan dependensi dan image kandidat sesuai prosedur pengelola. Tinjau perubahan lockfile dan identitas image yang benar-benar akan dirilis.

## Pemeriksaan image sebelum deployment

Pasang Trivy pada mesin build. Gunakan Docker Compose v2 pada checkout Git
kandidat yang bersih. Bangun image terlebih dahulu, lalu periksa seluruh
image lokal yang dirujuk proyek. Gunakan nama proyek dan environment yang
sama untuk build, pemeriksaan, dan deployment. Jangan tampilkan hasil
render Compose berisi rahasia.

```sh
docker compose --env-file /etc/nosurat/production.env build --pull postgres app migrate prepare-uploads
npm run check:deploy -- --env-file /etc/nosurat/production.env --backup-root /mnt/nosurat-backups
```

Tambahkan --fresh untuk instalasi pertama. Sesuaikan --backup-key dan
--offsite jika lokasi tidak mengikuti cron. Pemeriksaan ini tidak memulai
layanan. Jika lulus, deploy image yang sama tanpa build atau pull ulang.
Perintah terpisah untuk memeriksa kandidat lokal adalah
`npm run check:images -- --image TAG_APP --postgres TAG_POSTGRES`.
Gunakan --offline hanya untuk uji ulang dengan basis data Trivy lokal yang
sudah diperbarui. Pemeriksaan metadata npm mencakup dependensi development.
Image app, migrate dan prepare-uploads harus memiliki pengguna bawaan
non-root dan healthcheck. Compose mengganti pengguna untuk prepare-uploads
hanya saat menyesuaikan kepemilikan volume tanpa jaringan.

Pemeriksaan keluar dengan status gagal untuk temuan HIGH atau CRITICAL,
inventaris kosong, kegagalan alat, atau pemeriksaan runtime yang gagal.
Validasi temuan tingkat lain dan risiko tersisa sebelum persetujuan rilis.
Periksa ulang setelah perubahan image, lockfile, atau versi advisori.

## Sebelum membuka trafik produksi

- [ ] Verifikasi [umur log](audit.md) setelah pemeliharaan. Periksa juga Nginx, Docker, OS dan setiap tujuan pengiriman log. Simpan bukti penghapusan berdasarkan usia tiga bulan untuk setiap sumber.
- [ ] Ulangi uji stabilitas minimal 15 menit di lingkungan terisolasi dan verifikasi pemulihan backup terenkripsi dengan [prosedur pengujian](testing.md).

- [ ] Verifikasi host dan jalur akses pemulihan lewat [panduan produksi](production.md), termasuk pemindaian malware, firewall, SSH, pembaruan, domain, TLS dan pembatasan port.
- [ ] Jalankan preflight dengan pengguna yang memiliki file konfigurasi dan kunci backup. Samakan jalur dengan cron. Instalasi baru menggunakan --fresh. Setelah bootstrap, kosongkan sandi awal dan ulangi tanpa --fresh.

```sh
python3 -B ops/preflight.py --env-file /etc/nosurat/production.env \
  --backup-root /mnt/nosurat-backups --offsite /mnt/nosurat-offsite \
  --backup-key /etc/nosurat/backup.key
```

- [ ] Periksa kepemilikan platform, MFA admin, batas peran, isolasi tenant, penomoran, unduh lampiran, logout dan pencabutan sesi di lingkungan tujuan.
- [ ] Uji reset ke kotak surat uji dengan pengirim default dan setiap override tenant yang aktif. Pastikan hanya satu email operasional harian dan pemeriksaan 30 menit tidak mengirim email.
- [ ] Verifikasi lokasi fisik kedua mount, salinan kunci terpisah dan [restore terenkripsi](backup-security.md) dari media eksternal. Dua perangkat lokal dapat lolos pemeriksaan perangkat tanpa memberi perlindungan saat VPS hilang. Catat waktu pemulihan dan terima secara eksplisit risiko kehilangan perubahan hingga satu bulan pada jadwal bulanan.
- [ ] Siapkan revisi untuk rollback dan salinan database serta lampiran yang cocok. Catat penanggung jawab, waktu pemeriksaan dan lokasi bukti tanpa kredensial. Pertahankan trafik tertutup bila validasi atau migrasi gagal.

**GO** hanya setelah seluruh butir relevan memiliki bukti lulus dan penanggung
jawab rilis menyetujui pembukaan trafik. Lulus pemeriksaan lokal atau preflight
saja tidak mengubah status produksi.

## Bukti audit lokal Fase 28

Trivy 0.77.0, database advisori 30 Desember 2026 pukul 07.18 UTC.
Hitungan adalah temuan paket menurut Trivy dan dapat mencakup beberapa
instalasi atau advisory yang sama. Kandidat yang diuji pada Mac tidak
menggantikan pemeriksaan image final di arsitektur VPS.

| Objek | Critical | High |
|---|---:|---:|
| package-lock.json termasuk development | 0 | 0 |
| Image aplikasi awal ab35aeb91f56 | 0 | 26 |
| PostgreSQL 16 Alpine lokal awal e013e867e712 | 1 | 82 |
| Aplikasi setelah pembaruan 5669976b6867 | 0 | 0 |
| PostgreSQL setelah pembaruan 707fcf2b2638 | 0 | 0 |

Image runtime aplikasi memperbarui paket Alpine dan menghapus npm serta
Yarn. Image PostgreSQL 16.16 memakai basis resmi dengan digest terkunci.
Dockerfile memperbarui paket Alpine dan mengganti pemanggilan gosu dengan
su-exec untuk menjalankan PostgreSQL sebagai pengguna postgres. Saat
memperbarui digest, periksa kembali entrypoint dan lakukan [uji Compose](testing.md).
Trivy belum mencantumkan Alpine 3.25 dalam daftar akhir dukungan lokalnya.
Verifikasi masa dukungan dan pembaruan image secara terpisah. Audit ini
tidak memeriksa database produksi, riwayat Git atau mesin VPS.

## Fase 32 — keputusan lokal 31 Desember 2026

Uji lokal lulus untuk [integritas transaksi dan stabilitas](performance.md),
pemulihan terenkripsi, Compose dan restart PostgreSQL. Dua salinan
terenkripsi sintetis berhasil dipulihkan secara terpisah. Klaster baru
sehat setelah 25,16 detik dan verifikasi fungsional dua tenant selesai
setelah 28,05 detik. Data rusak dan checksum tidak lengkap ditolak.
Sesi lama ditolak, lampiran terisolasi dan nomor berikutnya benar.
Durasi lokal ini tidak mencakup pengadaan VPS, DNS atau unduhan offsite.

Pemeriksaan lokal mencakup 45 tes Node, 28 tes Python, TypeScript dan
build. Pemindaian Trivy offline lockfile serta image aplikasi 399cd559ec6d
dan PostgreSQL 707fcf2b2638 tidak melaporkan HIGH atau CRITICAL. Perbarui
advisori dan verifikasi masa dukungan Alpine sebelum rilis.

Keputusan produksi tetap NO-GO sampai bukti host, TLS, pengiriman email,
backup nyata, retensi berbasis umur dan latensi staging tersedia. Pemeriksaan
log pada container sementara membuktikan konfigurasi ukuran dan jalur baca
audit. Pemeriksaan tersebut tidak membuktikan perilaku selama tiga bulan.
