# Uji penerimaan No Surat — fase 33

Gunakan dua perusahaan uji A dan B, dua departemen di A, paket dengan
seluruh fitur dan satu paket terbatas. Siapkan data sintetis dan kotak
surat uji. Jalankan tindakan perubahan hanya di lingkungan uji.
Catat versi, tanggal, penguji, perangkat dan paket. Pada setiap baris
isi hasil aktual, lulus/gagal dan tautan bukti yang sudah disamarkan.
Kotak kosong menunggu konfirmasi pengguna bisnis.

## Acuan akses untuk paket lengkap

| Profil | Surat | Laporan dan audit | Pengelolaan |
|---|---|---|---|
| SUPER_ADMIN tenant | Buat, edit, terbitkan, batalkan dan kelola lampiran | Lihat, ekspor dan baca audit | Master, pengguna, role khusus, identitas, paket dan pengaturan |
| ADMIN_GA_HRD | Buat, edit, terbitkan, batalkan dan kelola lampiran | Lihat, ekspor dan baca audit | Kelola master dan lihat pengguna, tanpa pengaturan super admin |
| STAFF | Buat, edit, terbitkan dan unggah sesuai departemen dan klasifikasi | Lihat laporan terbatas, tanpa ekspor atau menu audit | Baca master yang diizinkan |
| AUDITOR | Baca arsip yang diizinkan | Lihat laporan dan audit tersaring, tanpa ekspor | Baca master yang diizinkan |
| STAFF khusus dengan izin letter:create saja | Buat draf dalam lingkup staf, tanpa terbit, ubah atau unggah | Tanpa laporan dan audit | Baca master yang diizinkan |

Kelola Perusahaan hanya untuk operator platform yang ditunjuk. Uji juga
SUPER_ADMIN tenant biasa. Izin role khusus merupakan subset role dasarnya.
Fitur yang tidak termasuk paket harus tetap dibatasi oleh server.

## Checklist pengguna bisnis

- [ ] **Masuk dan keluar.** Uji sandi salah, sandi benar, MFA, lupa sandi dan tautan kedaluwarsa. Setelah keluar, tombol Kembali tidak membuka data pribadi.
- [ ] **Dashboard dan pencarian.** Cocokkan angka per periode dengan arsip. Buka kartu, ubah filter, buka detail dan kembali. Periksa pencarian tanpa hasil.
- [ ] **Formulir.** Uji tanggal kosong, perihal spasi, pengirim pendek, ringkasan pendek dan jenis surat tidak aktif. Pastikan alasan jelas dan tidak ada surat baru atau alokasi nomor.
- [ ] **Surat masuk, keluar dan internal.** Simpan draf per kategori. Pastikan draf belum bernomor resmi. Untuk surat masuk, coba menerbitkan tanpa nomor asli lalu lengkapi. Cocokkan departemen, periode dan format nomor resmi.
- [ ] **Edit dan pembatalan.** Ubah keterangan, periksa nomor tetap. Batalkan dengan alasan, cocokkan status di arsip, laporan dan audit. Pastikan nomor tidak dipakai kembali.
- [ ] **Lampiran.** Unggah dan unduh PDF uji. Coba jenis berkas terlarang. Bandingkan akses staf, auditor dan admin. Uji batal hapus sebelum konfirmasi hapus.
- [ ] **Laporan dan audit.** Bandingkan filter dengan CSV dan Excel. Verifikasi aksi, pelaku dan waktu. Auditor hanya menerima ringkasan yang diizinkan.
- [ ] **Master dan akun.** Uji tambah, ubah dan nonaktifkan data uji. Ganti departemen serta izin pengguna. Periksa pencabutan sesi dan perlindungan admin terakhir.
- [ ] **Isolasi perusahaan.** Gunakan dua sesi terpisah dan perihal berbeda. Cari data B dari A, lalu coba tautan detail serta lampiran B. Tidak boleh ada data B yang terbaca.
- [ ] **Paket dan operator.** Nonaktifkan satu fitur di A, periksa akses UI dan penolakan aksi server. Pastikan B tidak berubah. Uji undangan, penangguhan dan pengaktifan kembali perusahaan uji.
- [ ] **Desktop dan ponsel.** Gunakan keyboard, Escape, tombol kembali, menu, dialog, fokus dan perubahan orientasi. Pastikan aksi utama terjangkau serta tidak terpotong.
- [ ] **PWA.** Instal di perangkat uji, putuskan jaringan dan coba simpan. Sambungkan kembali, periksa status surat sebelum mengulang. Coba pembaruan saat formulir belum disimpan.

## Bukti dan keputusan

| ID skenario | Profil dan perusahaan | Hasil aktual | Status | Bukti / tiket | Penguji dan tanggal |
|---|---|---|---|---|---|
| | | | | | |

Tunda persetujuan bila ada kebocoran lintas perusahaan, aksi tanpa izin,
nomor ganda atau kehilangan data. Ulangi skenario yang diperbaiki.
Catat keputusan penerimaan, pengecualian dan penanggung jawabnya.
Hasil [regresi otomatis](testing.md) disimpan terpisah dari persetujuan ini.

## Tambahan fase 34

- [ ] Pada jaringan lambat, periksa status masuk dan pemuatan profil. Saat data perusahaan gagal dimuat, coba lagi tanpa mengetik ulang sandi. Pastikan pilihan Keluar kembali ke halaman masuk.
- [ ] Saat sesi sudah tidak berlaku, pastikan halaman masuk kembali muncul dan tombol coba lagi tidak membuka data perusahaan.
- [ ] Tekan dua kali saat menyimpan draf, menerbitkan dan membatalkan surat uji. Periksa hanya satu perubahan per aksi di arsip dan audit.
