# Fase 39 — Pemantauan dan pemulihan Office Letter System

## Pemeriksaan rutin

Pada VPS 74, pasang `install-security74.sh` dari direktori privat yang berisi versi yang sesuai dari `security74.py` dan `surat74.py` setelah instalasi [operasi lokal](surat74.md). Timer `nosurat-security.timer` berjalan pukul 05.30 WIB. Unit mengecek 13 kontrol konfigurasi, lalu mengalirkan server.ts, src, dist dan uploads dari container tanpa hak root ke ClamAV dengan akun clamav. Pemindaian tidak mencakup seluruh host, paket sistem, node_modules, atau isi PostgreSQL. Data tidak dikirim ke layanan pemindai luar.

Batas aliran arsip 512 MiB, hasil dekompresi 1 GiB, maksimum 100.000 file. Jika volume tumbuh, pecah pemindaian menjadi beberapa kelompok sebelum mencapai batas. Peringatan batas, kegagalan membaca data atau hasil lama memerlukan pemeriksaan. Jangan menganggap peringatan batas sebagai bukti infeksi. Tidak ada penghapusan otomatis. Hasil terbaru masuk laporan harian pukul 07.15 WIB. Periksa dengan akses operator di VPS.

```sh
systemctl list-timers 'nosurat-*' --all
systemctl show nosurat-security.service -p Result -p ExecMainStatus
/opt/dev-app.surat/ops/job preview
```

Jika ada peringatan, hentikan distribusi berkas terindikasi, simpan bukti dan periksa hasil pada salinan terisolasi. Periksa apakah basis data ClamAV diperbarui. Isolasi host bila diduga terkompromi dan lakukan pemulihan dari salinan yang diketahui bersih. Jangan mencetak isi env, sandi, kunci, atau data tenant ke log.

## Host eksternal

Aktifkan hanya setelah menentukan host yang dikelola pemilik. Untuk Mac, `external74.py publish` di VPS memerlukan grup privat pipi dengan anggota yang berwenang. Jalankan sebagai root setelah backup terverifikasi. Hanya arsip terenkripsi dan checksum yang diterbitkan di /var/lib/nosurat-export. Direktori ini masih berada di VPS dan tidak dihitung sebagai backup eksternal. `external74.py check` di Mac menggunakan konfigurasi SSH kc74 yang memverifikasi host key. Setiap pemeriksaan merekam hasil HTTPS lalu menarik arsip yang belum ada. Penyimpanan lokal ada di ~/Library/Application Support/OfficeLetterSystem dengan mode 0700. Arsip diperiksa sebelum dipindahkan dari staging. Arsip dengan nama yang sama dan hash berbeda harus diperiksa manual. Pemeriksaan checksum hanya menguji transfer, bukan keaslian sumber yang telah terkompromi.

Setelah tujuan disetujui, pasang `install-external74.sh` bersama `external74.py` di VPS. Timer publikasi berjalan pukul 04.30 WIB. Pada Mac, cek plist dengan `python3 ops/mac-monitor74.py --preview` kemudian gunakan `python3 ops/mac-monitor74.py --install` untuk memasang LaunchAgent. Pastikan satu pemeriksaan dan penarikan berhasil sebelum mengandalkan penjadwalan. Monitor ini menyimpan hasil HTTPS lokal dan tidak mengirim email.

Jangan menyimpan kunci dekripsi bersama arsip. Simpan kunci backup, MFA_ENCRYPTION_KEY, UID pemilik dan konfigurasi pemulihan di penyimpanan rahasia terpisah yang bisa diakses saat VPS mati. Pastikan kunci dapat dipulihkan sebelum menyatakan prosedur pemulihan siap. Mac yang tertidur, tanpa koneksi, atau penggunanya logout tidak dapat menjamin pemeriksaan 24 jam. Laporan yang dikirim VPS tidak tersedia saat host mati total. Jangan mengaktifkan pengirim kedua bersamaan tanpa mekanisme deduplikasi.

### Membaca hasil pemeriksaan Mac

Buka `~/Library/Application Support/OfficeLetterSystem/status.json` dan periksa waktu mulai (`timestamp`, detik Unix). LaunchAgent dijadwalkan setiap 30 menit. Bila hasil lebih dari satu jam, periksa apakah Mac aktif dan pekerjaan berjalan. Nilai `reachable` menunjukkan hasil HTTPS. Kolom `backup` bernilai `current` jika arsip terbaru dari indeks VPS sudah tersedia dan lolos checksum untuk bulan berjalan, `stale` jika tertinggal, atau `failed` jika pemeriksaan tidak selesai. Sampai sebelum pukul 06.00 WIB tanggal 1, arsip bulan sebelumnya masih diterima. Waktu arsip `latest` dalam UTC.

Jika HTTPS gagal, penarikan tetap dicoba. Perintah `check` hanya keluar dengan kode 0 jika HTTPS sehat dan backup terkini. Jika pemasangan Mac berhenti saat pemeriksaan awal, periksa status dan perbaiki penyebabnya sebelum mengulang instalasi.

## Akses darurat Platform Owner

1. Verifikasi identitas pemilik melalui jalur terpisah. Catat waktu, alasan, penanggung jawab dan tenant main. Pastikan akses administratif ke host tepercaya. Bila host tidak tepercaya, jalankan pemulihan di host pengganti lebih dahulu.
2. Bedakan masalah Gmail, sandi akun, dan faktor kedua. Periksa kesehatan aplikasi, waktu sistem, status Gmail dan kesesuaian UID owner dengan akun aktif di main. Jangan memindahkan hak operator ke tenant lain. Forgot Password publik memang tidak berlaku untuk owner.
3. Jika Gmail tidak tersedia, utamakan pemulihan kotak masuk. Jika Authenticator lama masih terdaftar, pemilik masih memegang perangkat atau kode pemulihan, serta kunci MFA asli tersedia, operator dapat memilih mode Authenticator yang didukung. Pertahankan MFA_REQUIRE_ADMINS=true. Simpan salinan konfigurasi privat sebelum mengganti OWNER_EMAIL_OTP menjadi false dan membuat ulang hanya layanan app. Jangan menghapus enrollment. Jika faktor lama tidak ada atau diduga bocor, hentikan langkah ini dan pulihkan akses email melalui penyedia.
4. Jika sandi akun terlupa, gunakan administrator main lain yang berwenang hanya jika prosedur resmi aplikasi mengizinkan perubahan akun tersebut. Jika tidak, eskalasikan ke pemilik sistem untuk pemulihan administratif terotorisasi. Jangan menyunting hash langsung, membuat sesi buatan, atau menonaktifkan MFA.
5. Setelah akses pulih, cabut sesi lain dari Keamanan Akun. Rotasi sandi dan kredensial yang diduga bocor. Setelah Gmail pulih, kembalikan OWNER_EMAIL_OTP=true, buat ulang app dan uji login baru di jendela privat. Tinjau audit, paket dan perubahan peran selama insiden.

## Simulasi dan kegagalan total

Jalankan `npm run test:recovery -- --encrypted` di Mac dengan Docker dan GnuPG. Ini hanya memakai data sintetis dua tenant. Uji ini tidak membuktikan ketersediaan arsip atau kunci produksi di luar host.

Untuk insiden nyata, hentikan penulisan ke host lama. Siapkan mesin bersih dengan PostgreSQL 16, image aplikasi tepercaya dan volume kosong. Pulihkan arsip terakhir yang terverifikasi ke lokasi privat baru sesuai [panduan backup](backup-security.md) dan [verifikasi database](README.md). Jalankan migrasi tanpa membuat akun bootstrap baru untuk memulihkan izin akses. Periksa jumlah data tiap tenant, nomor surat berikutnya, lampiran, penolakan sesi lama, dan login MFA. Terbitkan ulang undangan yang masih diperlukan.

Alihkan DNS atau proxy hanya setelah uji penerimaan. Pastikan hanya satu host menerima penulisan dan satu host mengirim laporan. Catat waktu pemulihan, tanggal backup, dan data yang harus direkonsiliasi. Jadwal bulanan dapat menyisakan hampir satu bulan data yang tidak ada dalam arsip.
