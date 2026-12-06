# mugimu-proxy

Daftar proxy publik per region untuk aplikasi **Mugimu** (tim Kerja Terus).
Dirawat langsung oleh Boz — aplikasi mengambil daftar ini lewat URL,
jadi isinya bisa diperbarui tanpa update APK.

## Cara pakai di Mugimu

Tempel URL raw file `proxy-list.txt` ini di kolom URL daftar proxy (tab Region):

```
https://raw.githubusercontent.com/batarok/mugimu-proxy/main/proxy-list.txt
```

## Format `proxy-list.txt`

- Header region di baris sendiri: `[US]`, `US:`, atau `# US`
- Di bawahnya satu proxy per baris: `1.2.3.4:8080` (dianggap HTTP),
  atau lengkap `http://1.2.3.4:8080` / `socks5://1.2.3.4:1080`
- Region yang kosong tidak muncul di aplikasi; yang tampil hanya
  region yang proxy-nya lolos cek aktif di aplikasi.

## Cara memperbarui

Edit `proxy-list.txt` (langsung di GitHub bisa), commit — aplikasi
mengambil versi terbaru setiap kali daftar dimuat ulang.
