# 22 · Paket & Langganan

## Gambaran besar

Setiap business **selalu** punya tepat satu subscription yang berjalan (status `ACTIVE` atau `PAST_DUE`). Business baru langsung mendapat paket **FREE** yang tidak pernah habis. Paket berbayar (BASIC, PRO) dibeli lewat Midtrans Snap atau diaktifkan manual oleh super admin.

Apa yang boleh dilakukan business dibaca dari **entitlement**: paket yang berlaku, batas outlet/user, dan flag fitur. Entitlement **dihitung dari tanggal** setiap kali dibaca, jadi tetap benar walaupun job terjadwal belum jalan.

| Konstanta | Nilai | Lokasi |
|---|---|---|
| `FREE_PLAN_CODE` | `"FREE"` | `src/modules/plan/plan.constants.ts` |
| `RENEWAL_REMINDER_DAYS` | `[7, 3, 1]` | `src/modules/plan/plan.constants.ts` |
| `GRACE_PERIOD_DAYS` | `3` | `src/modules/plan/plan.constants.ts` |
| `CHECKOUT_EXPIRY_MINUTES` | `15` | `src/modules/billing/billing.service.ts` |

## Paket

Sumber kebenaran paket adalah `PLAN_DEFINITIONS` di `plan.constants.ts`. `seedPlans()` (dipanggil `npm run db:seed` dan test) meng-upsert isinya ke tabel `Plan` dan `PlanPrice`, aman dijalankan berulang. Ubah paket di file ini, lalu seed ulang.

| | FREE | BASIC | PRO |
|---|---|---|---|
| Bulanan | Rp0 | Rp99.000 | Rp249.000 |
| Tahunan (`amount` − `discountAmount`) | - | Rp1.188.000 − Rp198.000 = **Rp990.000** | Rp2.988.000 − Rp498.000 = **Rp2.490.000** |
| `maxOutlets` | 1 | 1 | tanpa batas |
| `maxUsers` | 2 | 5 | tanpa batas |
| `qrOrdering` | ya | ya | ya |
| `onlinePayment` | - | ya | ya |
| `kds` | - | ya | ya |
| `advancedReports` | - | - | ya |

`maxUsers` menghitung user unik di business (anggota business + staf semua outlet). Cara kuota dicek ada di [21 · Multi-Tenant](21-multi-tenant.md#batas-paket-outlet--user).

### Di mana flag fitur dicek

| Flag | Tempat | Akibat bila tidak ada |
|---|---|---|
| `qrOrdering` | `resolvePublicTable` (order QR publik) | `404 not_found` di halaman QR |
| `onlinePayment` | `startOnlinePayment` (pelanggan bayar online) | `403 plan_feature_unavailable`. Lihat [25 · Pembayaran Gateway](25-pembayaran-gateway.md) |
| `kds` | `requireFeature("kds")` di semua route dapur, dan saat join room dapur di Socket.IO | HTTP `403 plan_feature_unavailable`; Socket.IO menjawab ack `{ ok: false, error: "plan_feature_unavailable" }`. Lihat [24](24-order-kasir-dapur.md), [29](29-realtime.md) |
| `advancedReports` | `requireFeature("advancedReports")` di laporan lanjutan | `403 plan_feature_unavailable`. Lihat [27 · Laporan](27-laporan.md) |

Penarikan dana **bukan** fitur paket dan tersedia di semua paket. Saldo adalah uang milik outlet, jadi business yang turun ke Free (misalnya telat bayar) tetap bisa menarik sisa saldonya. Yang dibatasi paket cukup pemasukan online-nya (`onlinePayment`). Lihat [26 · Saldo & Penarikan](26-saldo-penarikan.md).

Flag baru harus ditambahkan dulu ke array `FEATURES`. Flag yang tidak dikenal di kolom `Plan.features` diabaikan, flag yang hilang dianggap `false`.

## Katalog paket (publik)

`GET /api/v1/plans`, tanpa login. Untuk halaman harga.

```json
{
  "success": true,
  "data": [
    {
      "code": "BASIC", "name": "Basic", "description": "Untuk satu outlet yang sudah berjalan",
      "maxOutlets": 1, "maxUsers": 5,
      "features": { "qrOrdering": true, "onlinePayment": true, "kds": true, "advancedReports": false },
      "prices": [
        { "id": "…", "interval": "MONTHLY", "amount": "99000", "discountAmount": "0", "currency": "IDR" },
        { "id": "…", "interval": "YEARLY", "amount": "1188000", "discountAmount": "198000", "currency": "IDR" }
      ]
    }
  ]
}
```

`prices[].id` adalah `planPriceId` yang dipakai saat checkout.

## Entitlement

`getEntitlement(db, businessId)` di `plan.service.ts`. Dikembalikan sebagai `entitlement` di `GET /businesses/:businessId`.

```json
{
  "subscriptionId": "…",
  "status": "PAST_DUE",
  "currentPeriodEnd": "2027-01-31T03:00:00.000Z",
  "graceEndsAt": "2027-02-03T03:00:00.000Z",
  "plan": { "code": "BASIC", "name": "Basic" },
  "limits": { "maxOutlets": 1, "maxUsers": 5 },
  "features": { "qrOrdering": true, "onlinePayment": true, "kds": true, "advancedReports": false }
}
```

Cara menghitung, dari subscription `ACTIVE`/`PAST_DUE` business:

| Kondisi | `status` | Paket yang berlaku | `graceEndsAt` |
|---|---|---|---|
| `currentPeriodEnd` kosong (FREE) | status di database | Paket subscription | `null` |
| Sekarang < `currentPeriodEnd` | status di database | Paket subscription | `null` |
| `currentPeriodEnd` ≤ sekarang < akhir + 3 hari | `PAST_DUE` | **Paket subscription** (fitur tetap jalan) | `currentPeriodEnd` + 3 hari |
| Sekarang ≥ akhir + 3 hari | `EXPIRED` | **FREE** | `null` |
| Tidak ada subscription | `null` | FREE (dicatat `logger.warn`, seharusnya tidak terjadi) | `null` |

`graceEndsAt` disediakan untuk banner "segera perpanjang" di frontend.

### Kenapa dihitung dari tanggal?

Job siklus langganan berjalan berkala (default tiap 60 menit) dan bisa saja mati. Kalau entitlement menunggu job mengubah status, business bisa memakai fitur berbayar lebih lama dari yang dibayar. Job tetap dibutuhkan untuk menyimpan status ke database dan mengirim email.

## Status subscription

| Status | Arti |
|---|---|
| `PENDING` | Dibuat saat checkout, menunggu pembayaran. **Tidak memengaruhi paket aktif** |
| `ACTIVE` | Sedang berjalan |
| `PAST_DUE` | Periode sudah habis, dalam masa tenggang 3 hari. Fitur paket tetap jalan |
| `EXPIRED` | Masa tenggang habis. Business sudah dipindah ke subscription FREE baru |
| `CANCELLED` | Digantikan subscription lain, atau checkout gagal/kedaluwarsa |

Database menjamin **maksimal satu `ACTIVE`/`PAST_DUE` per business** lewat partial unique index (`WHERE status IN ('ACTIVE','PAST_DUE')`, di migration `qrave_core_schema`). Karena itu, setiap penggantian paket selalu meng-`CANCELLED` yang lama **dulu**, baru mengaktifkan yang baru.

Harga disalin ke subscription (`amount`, `discountAmount`, `currency`) saat dibuat. Perubahan harga paket tidak mengubah subscription yang sudah ada.

## Checkout lewat Midtrans

| Method | Path | Akses | Catatan |
|---|---|---|---|
| `POST` | `/businesses/:businessId/subscription/checkout` | OWNER | Body `{ planPriceId }`. 201 |
| `GET` | `/businesses/:businessId/subscription/payments/:paymentId` | OWNER, ADMIN | Status pembayaran. Pembayaran business lain → 404 |
| `POST` | `/webhooks/midtrans` | Publik (signature) | Notifikasi dari Midtrans. Lihat [25 · Pembayaran Gateway](25-pembayaran-gateway.md) |

```
1. Frontend memanggil checkout dengan planPriceId
2. Gateway belum dikonfigurasi                      → 503 payment_gateway_unavailable
   Harga tidak aktif / paket tidak aktif / tidak ada → 404 plan_price_not_found
   Total (amount − discountAmount) ≤ 0, mis. FREE   → 400 plan_price_not_payable
3. Satu transaction: Subscription PENDING + SubscriptionPayment PENDING
   (expiresAt = +15 menit) + audit subscription.checkout
4. DI LUAR transaction: buat transaksi Snap, reference = "SUB-" + paymentId
   Midtrans gagal → payment FAILED, subscription CANCELLED, 502 payment_gateway_error
5. 201 → { paymentId, subscriptionId, amount, currency, expiresAt, snapToken, redirectUrl }
6. Frontend membuka popup Snap dengan snapToken (atau redirectUrl)
7. Setelah popup ditutup, frontend mem-poll GET .../subscription/payments/:paymentId
```

Panggilan ke Midtrans sengaja di luar transaction: request jaringan tidak boleh menahan koneksi database.

### Status pembayaran (polling)

`GET .../subscription/payments/:paymentId` mengembalikan pembayaran beserta ringkasan subscription-nya (`status`, `currentPeriodStart`, `currentPeriodEnd`, `plan`, `planPrice.interval`).

Kalau pembayaran masih `PENDING`, backend **menanyakan status langsung ke gateway** sebelum menjawab. Ini cadangan bila webhook belum atau tidak sampai, misalnya saat development di localhost tanpa ngrok.

- Gateway punya transaksinya → hasilnya diterapkan (sama seperti webhook).
- Gateway belum punya transaksi dan sudah lewat `expiresAt` + 2 menit → dianggap `EXPIRED`.
- Sinkron gagal (mis. jaringan) → hanya dicatat di log; status lokal tetap dikembalikan.
- Sinkron memakai gateway yang tersimpan di kolom `provider` pembayaran itu, bukan gateway aktif saat ini.

### Menerapkan hasil gateway

`applyGatewayResult(paymentId, result)` di `billing.service.ts` dipakai oleh webhook dan polling. Fungsi ini **idempoten**: baris pembayaran dikunci (`FOR UPDATE`), jadi webhook dan polling yang datang bersamaan antre.

Webhook tidak mempercayai isi body. Setelah signature valid, status asli diambil ulang dari API gateway.

| Status lokal | Status gateway | Efek | Audit |
|---|---|---|---|
| `PENDING` | `PAID`, nominal cocok | Payment `PAID` + `paidAt`, subscription diaktifkan | `subscription-payment.paid` |
| `PENDING` | `PAID`, nominal **tidak** cocok | Tidak diaktifkan, `logger.error` (cek manual) | - |
| `PENDING` | `FAILED` / `EXPIRED` | Payment ikut status itu, subscription `CANCELLED` | `subscription-payment.closed` |
| `PAID` | `REFUNDED` | Payment `REFUNDED`. **Paket tidak diturunkan otomatis**, `logger.warn` | `subscription-payment.refunded` |
| bukan `PAID` (sudah ditutup) | `PAID` | Tidak ada perubahan, `logger.error`: uang masuk untuk checkout yang sudah ditutup, tangani manual | - |
| lainnya | - | Diabaikan (notifikasi duplikat / status belum berubah) | - |

Audit di sini memakai `actorType: "SYSTEM"`.

### Aktivasi & perpanjangan

`activatePendingSubscription()` di `plan.service.ts`:

```
1. Subscription harus masih PENDING (kalau tidak → null, tanpa perubahan)
2. Kunci baris Business
3. Perpanjangan? = paket + interval SAMA dengan subscription berjalan (planPriceId sama)
                   DAN periode lama belum lewat masa tenggang
4. periodStart = perpanjangan ? currentPeriodEnd lama : sekarang
5. Subscription lama → CANCELLED
6. Subscription PENDING → ACTIVE, currentPeriodEnd = periodStart + 1 bulan / 1 tahun
```

Perpanjangan disambung dari akhir periode lama, **termasuk bila dibayar saat masa tenggang**. Contoh: BASIC bulanan berakhir 10 Januari, dibayar 12 Januari (masih tenggang) → periode baru 10 Januari sampai 10 Februari. Hari tenggang tidak menjadi bonus.

Panjang periode dihitung `addInterval` (dalam UTC). Tanggal yang tidak ada di bulan tujuan dibulatkan ke akhir bulan: 31 Januari + 1 bulan = 28 Februari (29 di tahun kabisat), bukan 3 Maret; 29 Februari + 1 tahun = 28 Februari. Karena perpanjangan disambung dari akhir periode, langganan yang mulai tanggal 31 akan bergeser ke tanggal akhir bulan yang lebih pendek (31 Jan → 28 Feb → 28 Mar).

Ganti paket atau ganti interval (mis. BASIC → PRO, bulanan → tahunan) dianggap bukan perpanjangan: periode baru mulai saat pembayaran diterima.

Postman: folder **17. Langganan via Midtrans (Sandbox)** dan **18. Webhook Midtrans**.

## Aktivasi manual oleh super admin

`POST /api/v1/admin/businesses/:id/subscription`, hanya `SUPER_ADMIN`. Untuk kasus seperti pembayaran lewat transfer bank.

```json
{ "planCode": "BASIC", "interval": "MONTHLY" }
```

| Aturan | Isi |
|---|---|
| Business tidak ada | `404 business_not_found` |
| Paket/harga tidak ada atau tidak aktif | `404 plan_price_not_found` |
| Periode | Mulai **sekarang**. `currentPeriodEnd` = sekarang + interval. `planCode = FREE` → `null` (tidak pernah habis) |
| Subscription lama | `CANCELLED` |
| Audit | `subscription.activate-manual` |
| Respons | 201 + subscription baru |

Berbeda dengan pembayaran lewat gateway, aktivasi manual **tidak** menyambung periode lama. Postman: folder **15. Super Admin**.

## Siklus langganan (job)

`runSubscriptionJobs()` di `src/modules/plan/subscription.job.ts`. Dijalankan scheduler (lihat [30 · Job Terjadwal](30-job-terjadwal.md)) atau manual lewat `POST /api/v1/admin/subscriptions/run-jobs`. Respons: `{ expired, pastDue, reminded }` (jumlah yang diproses).

Hanya subscription dengan `currentPeriodEnd` yang diproses. FREE (`currentPeriodEnd = null`) tidak pernah tersentuh.

Urutan per run (yang paling lanjut dulu, supaya satu subscription tidak mendapat dua email dalam satu run):

| # | Langkah | Kriteria | Perubahan | Audit | Email ke OWNER |
|---|---|---|---|---|---|
| 1 | Turun ke FREE | `ACTIVE`/`PAST_DUE`, `currentPeriodEnd` ≤ sekarang − 3 hari | Status `EXPIRED` + subscription FREE baru | `subscription.expired` | "… sekarang memakai paket Free" |
| 2 | Masa tenggang | `ACTIVE`, `currentPeriodEnd` ≤ sekarang | Status `PAST_DUE` | `subscription.past-due` | "Paket … sudah berakhir" + tanggal akhir tenggang |
| 3 | Pengingat | `ACTIVE`, berakhir dalam 7 hari ke depan | `lastReminderDays` diisi | - | "Paket … berakhir {tanggal}" |

- Tiap langkah mengambil maksimal 200 subscription per run (`JOB_BATCH`), urut `currentPeriodEnd` paling lama.
- Satu subscription gagal hanya dicatat di log; yang lain tetap diproses.
- Email dikirim ke semua OWNER aktif business, **setelah** transaction commit, best effort (gagal kirim hanya dicatat). Tanggal ditulis dalam format Indonesia, kalender Asia/Jakarta, mis. "31 Januari 2027".

### Pengingat H-7, H-3, H-1

Setiap run memilih **pengingat terdekat yang sudah jatuh tempo**. Contoh: sisa 2,5 hari → pengingat "3 hari".

`lastReminderDays` menyimpan pengingat terakhir yang terkirim. Pengingat hanya dikirim bila lebih dekat dari yang terakhir (7 → 3 → 1), jadi job yang dijalankan berulang tidak mengirim ulang. Kalau job sempat mati beberapa hari (mis. dari sisa 8 hari langsung ke sisa 2 hari), hanya pengingat terdekat yang dikirim, bukan semuanya.

Business yang disuspend super admin tidak diingatkan (owner tidak bisa memperpanjang selama disuspend). Setelah diaktifkan kembali, pengingat terdekat yang jatuh tempo dikirim pada run berikutnya. `PAST_DUE` dan `EXPIRED` tetap berjalan.

Subscription hasil perpanjangan adalah baris baru dengan `lastReminderDays` kosong, sehingga pengingat untuk periode berikutnya berjalan lagi dari awal.

### Aman dijalankan paralel

Setiap perubahan memakai `updateMany` dengan kondisi yang sama di `where` (status dan tanggal). Kalau kondisinya sudah berubah (job lain lebih dulu, atau business baru saja memperpanjang), `count = 0` dan langkah itu dilewati tanpa email. Langkah turun ke FREE juga mengunci baris `Business`, sehingga antre dengan aktivasi pembayaran perpanjangan. Diuji di `tests/subscription-job.test.ts` ("dua job paralel tidak membuat dua paket FREE").

## Downgrade

Saat paket turun ke FREE (atau paket lain dengan batas lebih kecil):

- **Data tidak dihapus.** Outlet, menu, dan staf yang sudah ada tetap ada dan tetap bisa dipakai.
- Batas outlet/user hanya dicek saat **menambah** outlet, mengaktifkan lagi outlet, atau menambah anggota. Jadi yang diblok hanya penambahan baru (`403 plan_limit_reached`).
- Fitur yang tidak ada di paket baru langsung tertutup (`403 plan_feature_unavailable`, atau 404 untuk halaman QR bila `qrOrdering` mati).

## Error terkait

| Status | Kode | Kapan |
|---|---|---|
| 400 | `plan_price_not_payable` | Checkout paket gratis |
| 403 | `plan_limit_reached` | Melebihi `maxOutlets` / `maxUsers` |
| 403 | `plan_feature_unavailable` | Fitur tidak ada di paket |
| 404 | `plan_price_not_found` | `planPriceId` / `planCode` + `interval` tidak ditemukan atau tidak aktif |
| 404 | `business_not_found` | Aktivasi manual, business tidak ada |
| 502 | `payment_gateway_error` | Gateway gagal membuat transaksi |
| 503 | `payment_gateway_unavailable` | Gateway belum dikonfigurasi |

Lihat juga [11 · Kode Error](11-kode-error.md).
