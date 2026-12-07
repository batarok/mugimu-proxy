# Mugimu proxy checker (Cloudflare Worker)

Worker ini mengecek proxy di `proxy-list.txt` dan hanya menampilkan proxy
yang aktif. Alarm berjalan tiap 30 detik, tapi satu siklus cek TIDAK
selesai dalam 30 detik: Cloudflare membatasi socket simultan sampai 6
koneksi, jadi untuk 79 proxy dengan timeout 5 detik satu siklus
worst-case ±70 detik (79/6 ≈ 14 giliran × 5 detik). Alarm berikutnya
dijadwalkan setelah siklus selesai, jadi siklus tidak bertumpuk.

Proxy yang gagal TIDAK langsung dihapus (bukan hard-remove): ia tetap
tampil sebagai last-known-good selama gagal < 3 siklus berturut-turut dan
terakhir aktif < 10 menit. Setelah itu ia disingkirkan sampai hidup lagi
pada cek berikutnya.

## Endpoint

- `/proxy-list.txt` — daftar per region berisi proxy aktif saja.
  Tempel URL ini ke kolom "URL daftar proxy per region" di Mugimu.
- `/status.json` — rincian hasil cek terakhir (aktif/tidak + waktu respons).
- `/` — ringkasan singkat.

## Deploy

Butuh akun Cloudflare (gratis cukup; Durable Objects tersedia di paket
Workers Free sejak 2024 untuk kelas SQLite-backed — bila akun menolak,
pakai paket Workers Paid).

```bash
cd worker
npx wrangler login
npx wrangler deploy
```

Setelah deploy, URL worker berbentuk
`https://mugimu-proxy-checker.<subdomain>.workers.dev/proxy-list.txt`.

Catatan: cek pertama berjalan beberapa detik setelah endpoint pertama
kali dibuka (alarm awal), lalu berulang tiap 30 detik — tapi ingat satu
siklus penuh bisa memakan waktu sampai ±70 detik untuk 79 proxy, jadi
`checked_at` di `/status.json` adalah patokan kesegaran hasil, bukan
interval alarm.
