# Backup terenkripsi dan pemulihan bulanan

## Persiapan

Pasang GnuPG 2.2 atau lebih baru dengan dukungan --no-symkey-cache, Docker,
Python 3.9+ dan berkas ops bersama-sama. Gunakan host dengan satu penulis
dan lampiran lokal. Pastikan waktu host sesuai jadwal. Konfigurasi contoh
ada di [nosurat.cron](nosurat.cron).

- BACKUP_ROOT adalah mount primer privat 0700. BACKUP_OFFSITE adalah mount
  privat 0700 pada filesystem berbeda di luar VPS, misalnya penyimpanan
  jaringan terenkripsi. Keduanya harus berada di luar repositori. Skrip
  memeriksa mount dan perangkat, operator harus memastikan lokasi fisik,
  hak akses dan perlindungan dari penghapusan di penyedia. Salinan yang
  dapat ditulis VPS tidak memberi jaminan pemulihan setelah kompromi host.
- BACKUP_KEY_FILE menunjuk berkas reguler pribadi milik pengguna cron,
  berisi tepat 64 digit heksadesimal acak. Simpan di luar repositori dan
  kedua mount. Buat sekali pada host tepercaya dengan direktori /etc/nosurat
  privat yang sudah ada. Perintah menolak menimpa kunci lama.

```sh
sudo python3 -c 'import os,secrets; os.umask(0o077); open("/etc/nosurat/backup.key","x").write(secrets.token_hex(32))'
```

Simpan salinan kunci pemulihan di pengelola rahasia terpisah sebelum
mengaktifkan jadwal. Kunci hilang berarti arsip tidak dapat dibuka. Saat
rotasi, pertahankan kunci lama beserta rentang tanggal penggunaannya sampai
semua arsip terkait kedaluwarsa. Jangan gunakan kunci MFA untuk backup.

Sediakan direktori sementara lokal pada media terenkripsi, misalnya
TMPDIR=/mnt/secure-work/nosurat dengan mode 0700. Tetapkan di cron dan
shell. Siapkan ruang untuk dump, lampiran, tar, hasil dekripsi dan volume
PostgreSQL uji. Data sementara tidak terenkripsi oleh skrip. Periksa sisa
direktori sementara setelah gangguan daya. Docker juga memerlukan ruang
untuk database restore. Jangan gunakan penyimpanan eksternal sebagai TMPDIR.

## Operasi

Gunakan variabel cron dalam shell sesuai [panduan operasi](production.md).
Backup menghentikan aplikasi sewaktu menyalin lampiran dan mengambil dump.
Proses aplikasi dijalankan kembali sebelum enkripsi dan verifikasi.

- Tanggal 1 pukul 02.15, scheduled-backup menghasilkan backup.tar.gpg
  dengan GnuPG AES256, sha256 dan penanda verified setelah uji restore.
  Kunci dibaca melalui stdin. Hanya bundel terenkripsi dan metadata
  verifikasi yang disalin ke mount kedua. Kedua salinan diuji terpisah
  memakai PostgreSQL sementara tanpa jaringan eksternal. Setelah kedua
  uji sukses, retensi berlaku pada kedua mount untuk bulan berjalan dan
  dua bulan sebelumnya. Backup lama yang belum terenkripsi tidak diubah.
- Pada tanggal 8, 15, 22 dan 28 pukul 03.15, rehearse memeriksa bundel
  utama dan menguji ulang salinan eksternal. Salinan yang hilang dibuat
  ulang dari bundel lokal terverifikasi. Jika salinan rusak, pekerjaan
  gagal tanpa menimpanya. Periksa penyebab sebelum memindahkannya ke
  karantina. Setelah mount pulih, jalankan `python3 ops/operations.py rehearse`.
  Tindakan ini tidak menghentikan aplikasi dan tidak memicu retensi.
- Monitor 30 menit membaca status dan ukuran berkas. Laporan cron pukul
  07.15 memuat status enkripsi dan uji restore eksternal. Jika verifikasi
  lebih lama dari sembilan hari, mount hilang, atau pekerjaan terakhir
  gagal, laporan meminta pemeriksaan. Atur MAILTO dan uji mailer host.
  Jadwal tidak mengirim email per pemeriksaan.
- `python3 ops/operations.py backup` menjalankan alur yang sama tanpa
  retensi. Jangan menjalankan backup manual selama jam layanan aktif.
  Uji lokal tanpa menyentuh VPS menggunakan `npm run test:recovery -- --encrypted`.
  Tes menggunakan dua direktori sementara untuk simulasi mount. Uji ulang
  dengan penyimpanan nyata dan email sebelum membuka produksi.

## Pemulihan dari salinan tepercaya

Pada host pemulihan terisolasi, pasang kunci periode yang tepat dan
tentukan BUNDLE ke direktori surat-YYYYMMDDTHHMMSSZ yang terverifikasi.
Gunakan direktori tujuan baru pada media terenkripsi.

```sh
export BACKUP_KEY_FILE=/etc/nosurat/backup.key
python3 ops/sealed.py "$BUNDLE" /secure/restore/plain
python3 ops/recovery.py verify /secure/restore/plain --database nosurat_check_dr --uploads /secure/restore/uploads
```

Atur PGDATABASE dan parameter PostgreSQL menurut [panduan restore](README.md).
Checksum mendeteksi perubahan terhadap manifest. Pastikan asal arsip tepercaya.
Lanjutkan dengan migrasi izin, retensi audit dan pemeriksaan tiap tenant.
Pisahkan arsip asli dari hasil pemulihan. Jangan menyalin berkas hasil
dekripsi ke repositori atau mount backup.
