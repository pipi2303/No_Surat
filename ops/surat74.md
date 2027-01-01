# Operasi Office Letter System pada VPS 74

Paket ini khusus untuk proyek Compose `dev-app-surat`, aplikasi `dev-app.surat`, PostgreSQL `dev-app.surat-db` dan port loopback 3174. Jangan memasang template cron generik bersamaan dengan timer ini. Gunakan direktori privat yang berisi salinan tepercaya dari `install-surat74.sh`, `surat74.py`, `operations.py`, `recovery.py`, `sealed.py`, `log_age.py`, `security74.py` dan `audit-prune.sql`. Jalankan `bash install-surat74.sh` sebagai root dari sana. Installer tidak mengganti kunci yang sudah ada.

| Jadwal WIB | Pekerjaan |
|---|---|
| Setiap jam pada menit 00 dan 30 | Periksa API lokal, HTTPS dari VPS, kapasitas disk dan umur backup. Tanpa email. |
| Tanggal 1 pukul 02.15 | Hentikan app selama penyalinan data dan dump. Nyalakan kembali sebelum enkripsi dan pengujian restore. |
| Tanggal 8, 15, 22, 28 pukul 03.15 | Ulangi uji pemulihan arsip terakhir dalam PostgreSQL tanpa jaringan. |
| Setiap hari pukul 07.15 | Kirim satu ringkasan 24 jam ke pinus.admin888@gmail.com melalui SMTP Gmail server. |
| Setiap hari pukul 07.20 | Rotasi log operasi dan hapus log operasi serta catatan audit yang melewati tiga bulan. |

Backup disimpan di `/var/backups/dev-app.surat` pada disk VPS. Kunci privat berada di `/etc/nosurat/backup.key`. Salinan terenkripsi dan kunci pemulihan perlu disimpan secara terpisah di luar VPS. Simpan juga kunci MFA dan konfigurasi privat aplikasi di penyimpanan rahasia yang sesuai. Jika VPS hilang, backup lokal beserta kuncinya bisa ikut hilang. Kunci dan isi env tidak boleh dicatat dalam Git atau log.

Setelah restore berhasil, pekerjaan bulanan mempertahankan arsip terverifikasi bulan berjalan dan dua bulan sebelumnya. Arsip gagal perlu ditinjau. Jadwal bulanan yang terlewat saat VPS mati dapat dijalankan ketika server menyala kembali. Jangan menjalankan saat ada deployment. Saat pemadaman di tengah backup, periksa apakah aplikasi sudah hidup kembali.

## Pemeriksaan operator

Jalankan perintah berikut sebagai root. Preview tidak mengirim email.

```sh
systemctl list-timers 'nosurat-*' --all
/opt/dev-app.surat/ops/job preview
python3 -B /opt/dev-app.surat/ops/log_age.py --project dev-app-surat
```

Untuk menguji snapshot sementara tanpa menghentikan aplikasi gunakan `/opt/dev-app.surat/ops/job drill`. Jika terjadi penulisan bersamaan, hasil uji dapat gagal. Snapshot sementara dihapus setelah pemeriksaan. Uji ini tidak menggantikan backup terjadwal. Untuk verifikasi ulang backup tersimpan gunakan `systemctl start nosurat@rehearse.service`.

Timer lokal tidak dapat mengamati VPS yang mati total. Format log Docker tetap json-file 10 MiB × 3 per container dan batas ukuran tidak menjamin batas umur. Periksa laporan log_age secara terpisah. Jangan mengedit langsung file log yang dikelola Docker.
