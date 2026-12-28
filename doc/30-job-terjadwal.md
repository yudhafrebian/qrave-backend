# 30 · Job Terjadwal

## Gambaran besar

Backend menjalankan pekerjaan berkala **di dalam proses server itu sendiri** dengan `setInterval` (`src/jobs/scheduler.ts`). Tidak ada antrean atau cron eksternal. Setiap tick menjalankan lima job berurutan:

| # | Job | Fungsi | Isi |
|---|---|---|---|
| 1 | Settlement saldo | `settleDueBalances()` di `src/modules/balance/balance.service.ts` | Memindahkan saldo online yang sudah jatuh tempo dari pending ke available, lalu melunasi utang refund. Lihat [26 · Saldo & Penarikan](26-saldo-penarikan.md) |
| 2 | Siklus langganan | `runSubscriptionJobs()` di `src/modules/plan/subscription.job.ts` | Pengingat H-7/H-3/H-1, `PAST_DUE`, `EXPIRED` + paket FREE. Lihat [22 · Paket & Langganan](22-paket-langganan.md#siklus-langganan-job) |
| 3 | Hapus kunci idempotensi lama | `purgeIdempotencyKeys()` di `src/lib/idempotency.ts` | Menghapus `IdempotencyKey` yang lebih dari 7 hari. Lihat [10](10-referensi-api.md#header-idempotency-key-aman-dikirim-ulang) |
| 4 | Hapus akun | `runAccountDeletions()` di `src/modules/account/account.service.ts` | Menganonimkan akun yang masa tunggu 30 harinya habis (maks 100 per tick). Lihat [33](33-hapus-akun-data-pribadi.md#saat-jatuh-tempo-job) |
| 5 | Retensi data pribadi | `purgeExpiredPersonalData()` di file yang sama | Mengosongkan nama pelanggan order & IP/user agent audit lebih dari 365 hari, menghapus refresh token lama. Lihat [33](33-hapus-akun-data-pribadi.md#retensi-data-pribadi) |

Karena memakai `setInterval`, job **hanya jalan di server yang hidup terus** (`npm run dev` / `npm start`). Di Vercel (serverless), job tidak pernah jalan otomatis. Lihat [Deployment](#deployment).

Satu job punya **timer sendiri, tiap 5 menit** (`orderTick`, kunci `jobs:abandoned-orders`): `cancelAbandonedOrders()` di `src/modules/order/order.service.ts`. Isinya membatalkan order QR yang menahan stok tapi tidak dibayar, maksimal 200 per putaran. Job ini ikut mati bila `SETTLEMENT_INTERVAL_MINUTES=0` atau `RUN_JOBS=false`. Lihat [37](37-stok.md#order-qr-yang-ditinggal).

## Konfigurasi

| Env | Default | Arti |
|---|---|---|
| `SETTLEMENT_INTERVAL_MINUTES` | `60` | Jeda antar tick, untuk **semua** job (bukan hanya settlement). `0` = job otomatis dimatikan |
| `BALANCE_HOLD_DAYS` | `2` | Berapa hari dana pembayaran online ditahan sebelum bisa di-settle. Dipakai saat kredit dibuat, bukan oleh scheduler |
| `RUN_JOBS` | `true` | `false` = instance ini tidak menjalankan job sama sekali |
| `UNPAID_ORDER_EXPIRY_MINUTES` | `30` | Batas order QR yang tidak dibayar. `0` = job order tidak jalan |
| `REDIS_URL` | – | Bila diisi, tiap tick mengambil kunci Redis dulu sehingga hanya satu instance yang menjalankan job |

Lihat [02 · Konfigurasi](02-konfigurasi.md).

## Cara kerja scheduler

```
startJobs()   ← dipanggil src/server.ts saat startup
1. SETTLEMENT_INTERVAL_MINUTES ≤ 0 → log "jobs: job otomatis dimatikan", selesai
2. setInterval(tick, menit × 60.000), lalu timer.unref()
3. Langsung jalankan tick() sekali (tidak menunggu interval pertama)

tick()
1. running = true? → lewati tick ini (run sebelumnya belum selesai)
2. running = true
3. try settleDueBalances()        catch → log "jobs: settlement gagal"
4. try runSubscriptionJobs()      catch → log "jobs: siklus langganan gagal"
5. try purgeIdempotencyKeys()     catch → log
6. try runAccountDeletions()      catch → log "jobs: hapus akun gagal"
7. try purgeExpiredPersonalData() catch → log "jobs: bersihkan data pribadi gagal"
   finally running = false
```

- Tiap job punya `try/catch` sendiri. Settlement gagal tidak menghentikan siklus langganan.
- Log `info` hanya ditulis bila ada yang diproses (`settled`/`debited` > 0, atau `expired`/`pastDue`/`reminded` > 0).
- `timer.unref()`: timer tidak menahan proses Node tetap hidup.
- `stopJobs()` dipanggil di awal shutdown (`SIGTERM`/`SIGINT`) untuk menghentikan interval.

### Batas guard `running`

`running` adalah variabel di memori, jadi hanya mencegah tick **di proses yang sama** saling tumpang tindih. Guard ini tidak berlaku untuk:

- Server yang berjalan lebih dari satu instance (tiap instance punya scheduler sendiri).
- Pemicu manual lewat endpoint admin (memanggil fungsi job langsung, tanpa lewat `tick`).

Keamanan untuk kasus itu dijamin di level database, lihat [Aman dijalankan berulang & paralel](#aman-dijalankan-berulang--paralel).

## Pemicu manual

Untuk menjalankan job sekarang tanpa menunggu tick. Keduanya hanya `SUPER_ADMIN` (user lain → 403) dan wajib header `X-Requested-With` seperti request non-GET lainnya.

| Method | Path | Menjalankan | Respons `data` |
|---|---|---|---|
| `POST` | `/admin/balances/settle` | `settleDueBalances()` | `{ "settled": 1, "debited": 0 }` |
| `POST` | `/admin/subscriptions/run-jobs` | `runSubscriptionJobs()` | `{ "expired": 0, "pastDue": 1, "reminded": 2 }` |

```json
{ "success": true, "data": { "settled": 1, "debited": 0 } }
```

Angka adalah jumlah baris yang benar-benar diproses di run itu. Postman: folder **15. Super Admin** (run-jobs) dan **22. Saldo Outlet** (settle).

## Aman dijalankan berulang & paralel

Kedua job dirancang supaya run ganda (tick + tombol admin, atau dua instance) tidak memproses data dua kali.

| Job | Mekanisme |
|---|---|
| Settlement kredit | Per transaksi saldo: kunci baris `OutletBalance`, lalu ubah status entri `PENDING` → `COMPLETED` dengan `updateMany` bersyarat. `count = 0` (sudah di-settle atau sudah di-refund) → dilewati, saldo tidak diubah |
| Pelunasan utang refund | Sama seperti di atas, ditambah cek saldo available cukup di bawah kunci. Kurang → dilewati, dicoba lagi di run berikutnya |
| Pengingat langganan | `updateMany` hanya bila `lastReminderDays` masih kosong atau lebih besar dari pengingat yang mau dikirim. `count = 0` → email tidak dikirim |
| `PAST_DUE` | `updateMany` hanya bila status masih `ACTIVE` dan periode sudah lewat |
| `EXPIRED` + FREE | Kunci baris `Business`, lalu `updateMany` hanya bila status masih `ACTIVE`/`PAST_DUE` dan masa tenggang sudah lewat. Baru setelah itu FREE dibuat. Antre dengan aktivasi pembayaran perpanjangan yang juga mengunci `Business` |

Perilaku ini diuji: "dua settlement paralel tidak memindah dua kali" (`tests/balance.test.ts`) dan "dua job paralel tidak membuat dua paket FREE" (`tests/subscription-job.test.ts`).

Batas per run:

| Job | Maksimal per run |
|---|---|
| Settlement kredit | 500 entri, urut `availableAt` paling lama |
| Pelunasan utang refund | 500 entri, urut `createdAt` paling lama |
| Siklus langganan | 200 subscription per langkah, urut `currentPeriodEnd` paling lama |

Sisanya diproses di tick berikutnya.

Error ditangani per item di kedua job: satu entri saldo atau satu subscription yang gagal hanya dicatat di log (`jobs: settlement entri gagal` / `jobs: siklus langganan gagal`), dan item lain tetap diproses. Item yang gagal masih berstatus sama, jadi otomatis dicoba lagi di tick berikutnya.

## Deployment

| Cara jalan | Entry point | Job otomatis |
|---|---|---|
| `npm run dev` | `src/server.ts` (lewat `tsx watch`) | Jalan |
| `npm start` | `dist/server.js` | Jalan |
| Vercel | `src/app.ts` (default export, serverless function) | **Tidak jalan**. `server.ts` tidak dipakai, jadi `startJobs()` tidak pernah dipanggil |
| Test (Jest) | `app` di-import langsung | Tidak jalan. Test memanggil `settleDueBalances()` / `runSubscriptionJobs()` langsung |

`vercel.json` hanya mengatur `includeFiles` untuk template email. Tidak ada konfigurasi cron di sana.

Akibatnya, kalau backend di-deploy ke Vercel atau platform serverless lain:

- Saldo online tidak pernah pindah dari pending ke available.
- Status `PAST_DUE`/`EXPIRED` tidak tersimpan dan email pengingat tidak terkirim. Paket yang berlaku tetap benar, karena entitlement dihitung dari tanggal, tetapi business yang sudah lewat masa tenggang tidak mendapat subscription FREE baru di database.

Pilihan yang tersedia di kode saat ini: jalankan backend sebagai server yang hidup terus (mis. container dengan `npm start`), atau panggil kedua endpoint manual secara berkala dengan sesi super admin. Lihat juga [16 · Deployment](16-deployment.md).

Kalau server berjalan lebih dari satu instance:

- **Dengan `REDIS_URL`:** setiap tick memanggil `withLock("jobs:tick", 10 menit, …)` (`src/lib/lock.ts`). Kunci diambil dengan `SET lock:jobs:tick <token> NX PX`; instance yang gagal mengambil kunci melewatkan putaran itu. Kunci dilepas setelah selesai (juga saat error) hanya bila token-nya masih milik instance tersebut. Batas 10 menit adalah pengaman bila instance mati di tengah putaran.
- **Tanpa Redis:** semua instance menjalankan job. Ini tetap aman (lihat tabel di atas), hanya kerjanya berulang. Set `RUN_JOBS=false` di instance lain bila hanya satu instance yang perlu menjalankan job.

## Menambah job baru

Ikuti pola yang sudah ada di `tick()`:

1. Tulis fungsi job yang mengembalikan hitungan hasil, dan aman dijalankan paralel (guard di `where` atau kunci baris).
2. Tambahkan blok `try/catch` sendiri di `tick()`, supaya job lain tidak ikut gagal. Pastikan `running = false` tetap ada di `finally` terakhir.
3. Bila perlu pemicu manual, tambahkan route di `src/modules/admin/admin.routes.ts` (sudah dilindungi `requireRole(SUPER_ADMIN)`).
