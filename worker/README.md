# Mugimu proxy checker (Cloudflare Worker)

Worker ini mengecek proxy di `proxy-list.txt` tiap 30 detik dan hanya
menampilkan proxy yang aktif. Proxy yang mati disingkirkan sementara;
kalau hidup lagi, ia tampil lagi pada cek berikutnya.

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
kali dibuka (alarm awal), lalu berulang tiap 30 detik.
