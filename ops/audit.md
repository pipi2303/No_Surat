# Audit aktivitas dan peninjauan retensi

## Akses

Akses Jejak Audit memerlukan fitur auditTrail dan izin audit:view. Auditor mendapatkan ringkasan tanpa isi perubahan. Pemilik platform melihat aktivitas administratif tenant pada Riwayat platform. Rincian surat tidak ditampilkan melalui riwayat tersebut. Filter Dari dan Sampai menggunakan hari kalender WIB, termasuk kedua tanggal. Pilih Terapkan untuk menjalankan filter.

Web produksi memeriksa izin tabel audit saat startup. Role runtime dapat membaca dan menambahkan log sesuai tenant, tanpa UPDATE, DELETE atau TRUNCATE. Pemeriksaan ini tidak menjamin integritas terhadap pemilik database atau administrator infrastruktur. Batasi akses pemilik, pisahkan penyimpanan cadangan, dan periksa restore berkala.

## Data yang tersimpan

- Aktivitas login berhasil mencatat metode dan status faktor autentikasi. Penolakan kredensial serta kegagalan verifikasi faktor dicatat sebagai LOGIN_FAILED dan MFA_FAILED dengan aktor anonim. Permintaan yang ditolak lebih awal oleh pembatasan trafik, format input atau validasi tenant tidak masuk hitungan ini.
- Perubahan surat menyimpan identitas surat, nomor, status, tanggal dan relasi data master. Untuk perubahan isi, metadata mencatat nama kolom yang berubah. Teks perihal, isi, catatan internal dan nama berkas tidak disalin ke snapshot baru.
- Riwayat pengguna mempertahankan informasi hak akses. Referensi undangan menggunakan ID. Nama pelaku, UID, nomor surat, waktu dan alasan tindakan tetap dapat mengandung informasi pribadi. Jangan menuliskan rahasia atau data pribadi yang tidak diperlukan di kolom teks bebas.
- Filter pembacaan juga berlaku untuk snapshot lama. Data lama dan cadangannya tidak ditulis ulang. Penyaringan teks bebas tidak menjamin anonimisasi semua informasi.

## Retensi tiga bulan kalender

Setiap hari pukul 07.20 waktu host, tugas `maintain` pada `ops/nosurat.cron` menjalankan `ops/audit-prune.sql` sebagai pemilik database. Salin berkas SQL bersama skrip operasi. Hak akses aplikasi tetap dibatasi. Semua tenant termasuk tenant nonaktif mengikuti kebijakan yang sama.

Pembersihan menghapus permanen baris audit dengan waktu pembuatan lebih awal dari waktu eksekusi dikurangi tiga bulan kalender menurut zona sesi PostgreSQL. Baris tepat pada batas tetap disimpan. Riwayat aktivitas surat, akun dan platform yang melewati batas akan hilang. Data surat, nomor, lampiran dan akun tetap ada. Data di backup mengikuti siklus retensi backup. Setelah pemulihan, jalankan pembersihan sebelum membuka akses.

Untuk memeriksa jumlah yang akan terhapus tanpa mengubah data, gunakan akun pemilik database dan kueri berikut.

```sql
SELECT tenant_id, count(*) FROM public.audit_logs
WHERE created_at < (CURRENT_TIMESTAMP - INTERVAL '3 months')::timestamp
GROUP BY tenant_id;
```

Skrip `audit-review.sql` tetap tersedia untuk laporan baca-saja dengan parameter jumlah hari. Jika pemeliharaan gagal, periksa log nosurat-maintenance dan jadwal berikutnya.

## Verifikasi umur log di host

Jalankan setelah pemeliharaan dan setelah setiap sumber menghasilkan log.
Gunakan nama proyek Compose dari host yang benar. Contoh berikut memakai
nama proyek `nosurat`. Jalankan perintah kedua pada host pemantau terpisah.

```sh
python3 -B ops/log_age.py --project nosurat
python3 -B ops/log_age.py --external
```

Pemeriksaan ini hanya membaca data. Kode keluar 0 berarti sampel yang
diperiksa tidak menunjukkan log kedaluwarsa. Kode 1 berarti ada sumber
file yang kosong dari sisi inventaris atau ada data kedaluwarsa. Kode 2
berarti pemeriksaan tidak dapat diselesaikan. Simpan ringkasannya tanpa
menyalin isi log. Pastikan waktu host dan zona waktu PostgreSQL benar.

| Sumber | Kontrol | Batas bukti |
|---|---|---|
| Audit seluruh tenant | Pembersihan harian dengan ambang tiga bulan kalender, kemudian hitung ulang dalam transaksi baca saja | `expired_audit` menghitung baris lama. Pemulihan arsip perlu pembersihan ulang. |
| Monitor, backup, pemeliharaan | Rotasi harian oleh `maintain` | `files` menghitung file aktif dan arsip bernama standar. `expired` berdasarkan waktu modifikasi terakhir, bukan usia setiap baris. |
| Keterjangkauan dari luar VPS | Rotasi harian oleh `rotate-external` | Periksa di host eksternal dan periksa salinan yang diteruskan secara terpisah. |
| Aplikasi, migrasi, persiapan unggahan, PostgreSQL | Docker json-file dibatasi tiga berkas masing-masing 10 MB per container | `expired` menghitung container dengan keluaran lebih lama dari ambang. Hanya container proyek yang masih ada dan log yang dapat dibaca Docker yang dicakup. |
| Nginx, jurnal OS, audit SSH, penyimpanan terpusat | Dikelola administrator host | Verifikasi kebijakan rotasi dan penghapusan setiap tujuan, termasuk arsip terkompresi. Pemeriksaan otomatis ini tidak menjangkaunya. |
| Salinan cadangan | Siklus backup bulanan dan retensi tiga generasi terverifikasi | Backup dapat memuat audit lama. Periksa juga arsip gagal, salinan manual dan kebijakan versi penyimpanan eksternal. |

Rotasi karena ukuran tidak menjamin batas usia. Sebelum membuka trafik,
pastikan mekanisme retensi berbasis umur pada host dan setiap penerima
salinan log sudah teruji untuk tiga bulan kalender. Jangan memotong,
menyunting, atau menghapus berkas internal Docker secara langsung.
Pemeriksaan hanya menampilkan layanan yang ditemukan. Cocokkan dengan
daftar layanan, termasuk kontainer sekali jalan yang mungkin sudah dihapus.
