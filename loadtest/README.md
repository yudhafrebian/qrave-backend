# Load test

Skenario beban "jam ramai" dengan [k6](https://grafana.com/docs/k6/). Penjelasan lengkap, hasil, dan temuan ada di [doc/34-load-test.md](../doc/34-load-test.md).

Semua perintah memakai database terpisah `<nama db>_loadtest`, yang namanya diturunkan dari `DATABASE_URL` di `.env`. Database dev dan test tidak tersentuh.

## Persiapan (sekali)

1. Pasang k6: `winget install GrafanaLabs.k6` (Windows), `brew install k6` (macOS), atau lihat dokumentasi k6 untuk Linux.
2. Buat database load test dan jalankan migrasi: `node loadtest/run.js db`

## Menjalankan

Gunakan tiga terminal.

```bash
# 1. Isi data uji (MENGHAPUS isi database load test). ± 1,5 menit.
node loadtest/run.js seed

# 2. Build lalu jalankan server dalam mode LOAD_TEST (port dari PORT di .env)
node loadtest/run.js server

# 3. Jalankan skenario
node loadtest/run.js k6 peak -e PROFILE=smoke   # cek cepat ± 1 menit
node loadtest/run.js k6 peak                    # profil penuh ± 9 menit
```

Selama test berjalan, grafik live tersedia di **http://localhost:5665**. Setelah selesai, laporan HTML tersimpan di `loadtest/results/` dan bisa dibuka langsung di browser. Ringkasan per endpoint dicetak di terminal.

## Opsi

| Opsi | Contoh | Arti |
|---|---|---|
| `PROFILE` | `-e PROFILE=smoke` | `peak` (default, 8 menit), `smoke` (40 detik, beban kecil), `burst` (langsung puncak 3 menit) |
| `RATE` | `-e RATE=30` | Order pelanggan per detik di puncak (default 15) |
| `SKIP` | `-e SKIP=logins,hotspot` | Lewati skenario tertentu, untuk mencari penyebab |
| `BASE_URL` | `-e BASE_URL=http://localhost:4000` | Alamat server (default `http://localhost:2000`) |
| `LT_DASHBOARD=false` | env sebelum `node loadtest/run.js k6 ...` | Matikan dashboard |
| `DATABASE_POOL_SIZE` | env sebelum `node loadtest/run.js server` | Ukuran pool koneksi server |
| `LT_BUSINESSES`, `LT_OUTLETS`, `LT_TABLES`, `LT_HISTORY_DAYS`, `LT_ORDERS_PER_DAY` | env sebelum `node loadtest/run.js seed` | Ukuran data uji (default 20 usaha × 2 outlet, 20 meja, 60 hari × 150 order) |

## Mode `LOAD_TEST`

`node loadtest/run.js server` menyalakan server dengan `LOAD_TEST=true`:

- Payment gateway diganti gateway tiruan (`src/lib/payment-gateway/fake.ts`, jeda 300 ms seperti API sungguhan). Load test berperan sebagai gateway yang mengirim webhook ke `POST /api/v1/webhooks/fake`.
- Email tidak dikirim.
- Rate limit dimatikan.
- Setiap 5 detik server mencatat `load-monitor` di log: keterlambatan event loop (`loopP99Ms`), pemakaian pool database (`dbTotal`, `dbIdle`, `dbWaitingMax`), dan CPU.

Server **menolak menyala** bila `LOAD_TEST=true` bersamaan dengan `NODE_ENV=production`.

## Isi folder

| File | Isi |
|---|---|
| `run.js` | Pembantu: `db`, `seed`, `server`, `k6` |
| `seed.ts` | Data uji + riwayat order (SQL), menghasilkan `.data/fixtures.json` |
| `scenarios/peak.js` | Skenario k6: pelanggan QR, kasir, dapur, laporan, hotspot satu outlet, login, realtime |
| `.data/`, `results/` | Hasil seed dan hasil test (tidak di-commit) |
