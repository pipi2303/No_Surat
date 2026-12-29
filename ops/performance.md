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
