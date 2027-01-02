# 28 · Panel Super Admin

## Gambaran besar

Semua endpoint di `/api/v1/admin` hanya untuk user dengan role **`SUPER_ADMIN`**. `admin.routes.ts` memasang `router.use(requireAuth, requireRole(Role.SUPER_ADMIN))` di bagian atas, jadi setiap route di bawahnya ikut terlindungi. Tanpa login → `401`, user biasa (termasuk owner business) → `403`.

Isinya dua kelompok:

- **Modul `admin`** (`src/modules/admin`): kelola user, aktivasi paket manual, dan tombol pemicu job. Route rekening & penarikan juga dipasang di router ini, tapi kodenya ada di modul masing-masing.
- **Modul `admin-panel`** (`src/modules/admin-panel`): dashboard, daftar & detail business, suspend business, antrean "perlu refund", dan audit log.

Akun super admin dibuat lewat `npm run db:seed`. Lihat [08 · Otorisasi & Admin](08-otorisasi-admin.md). Folder Postman: **15. Super Admin** dan **25. Panel Super Admin**.

## Daftar endpoint

| Method | Path | Catatan |
|---|---|---|
| GET | `/admin/dashboard` | Ringkasan platform |
| GET | `/admin/businesses` | Daftar business + filter |
| GET | `/admin/businesses/:id` | Detail business |
| POST | `/admin/businesses/:id/suspend` | Suspend business |
| POST | `/admin/businesses/:id/unsuspend` | Aktifkan kembali business |
| POST | `/admin/businesses/:id/subscription` | Aktivasi paket manual |
| GET | `/admin/businesses/:id/invoices` | Invoice langganan satu business |
| GET | `/admin/invoices/:id` | Detail invoice langganan |
| GET | `/admin/payments/needs-refund` | Antrean pembayaran yang perlu dikembalikan |
| POST | `/admin/payments/:id/mark-refunded` | Tandai sudah dikembalikan |
| GET | `/admin/audit-logs` | Audit log |
| GET | `/admin/users` | Daftar user |
| PATCH | `/admin/users/:id/status` | Aktifkan / nonaktifkan user |
| POST | `/admin/balances/settle` | Jalankan settlement saldo sekarang |
| POST | `/admin/subscriptions/run-jobs` | Jalankan job langganan sekarang |
| GET | `/admin/bank-accounts` | Antrean verifikasi rekening |
| POST | `/admin/bank-accounts/:id/verify` | Verifikasi rekening |
| POST | `/admin/bank-accounts/:id/reject` | Tolak rekening |
| GET | `/admin/withdrawals` | Antrean penarikan dana |
| POST | `/admin/withdrawals/:id/process` | Proses penarikan |
| POST | `/admin/withdrawals/:id/complete` | Tandai selesai ditransfer |
| POST | `/admin/withdrawals/:id/reject` | Tolak penarikan |
| POST | `/admin/withdrawals/:id/fail` | Tandai gagal |

Endpoint daftar memakai pagination yang sama: query `page` (default 1) dan `pageSize` (default 20, maks 100). Response `{ success, data: [...], meta: { page, pageSize, total, totalPages } }`.

## Dashboard

`GET /admin/dashboard`

```json
{
  "success": true,
  "data": {
    "timezone": "Asia/Jakarta",
    "businesses": { "total": 2, "active": 2, "newLast30Days": 2 },
    "subscriptions": {
      "byPlan": [
        { "plan": "FREE", "name": "Free", "active": 1, "pastDue": 0 },
        { "plan": "BASIC", "name": "Basic", "active": 1, "pastDue": 0 },
        { "plan": "PRO", "name": "Pro", "active": 0, "pastDue": 0 }
      ],
      "pastDue": 0,
      "expiredLast30Days": 0
    },
    "months": [
      { "month": "2026-01", "subscriptionRevenue": "0", "onlineSales": "0", "onlineTransactions": 0 },
      { "month": "2026-12", "subscriptionRevenue": "99000", "onlineSales": "20000", "onlineTransactions": 1 }
    ],
    "pending": { "needsRefund": 1, "bankAccountsToVerify": 0, "withdrawalsToProcess": 0 }
  }
}
```

| Bagian | Isi |
|---|---|
| `businesses` | Jumlah semua business, yang `active`, dan yang dibuat dalam 30 hari terakhir |
| `subscriptions.byPlan` | Langganan `ACTIVE` dan `PAST_DUE` per paket. Semua paket muncul (urut pembuatan), termasuk yang belum dipakai |
| `subscriptions.pastDue` | Total `pastDue` dari semua paket |
| `subscriptions.expiredLast30Days` | Langganan berstatus `EXPIRED` yang berubah dalam 30 hari terakhir (`updatedAt`) |
| `months` | **12 bulan** terakhir sampai bulan ini, terlama dulu. Bulan tanpa transaksi tetap muncul dengan `0` |
| `months[].subscriptionRevenue` | Pendapatan Qrave: `SubscriptionPayment` berstatus `PAID`, per bulan `paidAt` |
| `months[].onlineSales`, `onlineTransactions` | Transaksi pelanggan yang lunas lewat payment gateway (`Payment` `PAID` dengan `provider` terisi) |
| `pending` | Pekerjaan yang menunggu super admin: antrean perlu refund yang belum selesai, rekening `PENDING_VERIFICATION`, penarikan `PENDING`/`PROCESSING` |

Bulan dihitung menurut kalender **WIB** (`DASHBOARD_TIMEZONE = "Asia/Jakarta"`), dengan teknik SQL yang sama seperti [27 · Laporan](27-laporan.md#di-balik-layar).

## Business

### Daftar

`GET /admin/businesses?search=owner@test.com&plan=basic&subscriptionStatus=ACTIVE&active=true`

| Query | Isi |
|---|---|
| `search` | Cocok sebagian (tidak peka huruf besar) dengan nama, slug, atau **email pemilik** (`OWNER`) |
| `plan` | Kode paket langganan yang berlaku, mis. `BASIC`. Otomatis diubah ke huruf besar |
| `subscriptionStatus` | `ACTIVE` atau `PAST_DUE`. Nilai lain → `400` |
| `active` | `true` / `false` |
| `page`, `pageSize` | Pagination |

Tanpa `subscriptionStatus`, filter `plan` hanya melihat langganan `ACTIVE`/`PAST_DUE`. Urutan: business terbaru dulu.

```json
{
  "id": "…",
  "name": "Kopi Senja",
  "slug": "kopi-senja",
  "active": true,
  "suspendedAt": null,
  "createdAt": "…",
  "owners": [{ "id": "…", "name": "Budi", "email": "owner@test.com" }],
  "outletCount": 1,
  "subscription": {
    "status": "ACTIVE",
    "currentPeriodEnd": "…",
    "plan": { "code": "BASIC", "name": "Basic" }
  }
}
```

`subscription` adalah langganan `ACTIVE`/`PAST_DUE`, atau `null` kalau tidak ada.

### Detail

`GET /admin/businesses/:id`. Id tidak ada atau bukan UUID → `404`.

| Field | Isi |
|---|---|
| Data business | `id`, `name`, `slug`, `legalName`, `phone`, `email`, `address`, `active`, `suspendedAt`, `suspendReason`, `createdAt` |
| `members` | Anggota business (`role` + user `id`, `name`, `email`, `active`), urut waktu bergabung |
| `outlets` | `id`, `name`, `code`, `timezone`, `active`, `createdAt` |
| `subscriptions` | 20 langganan terakhir, terbaru dulu, termasuk paket, interval, nominal, periode, dan 5 pembayaran terakhirnya |
| `entitlement` | Paket yang **benar-benar berlaku** sekarang (hasil `getEntitlement`, termasuk masa tenggang). Lihat [22 · Paket & Langganan](22-paket-langganan.md) |

### Suspend business

Untuk penyalahgunaan (penipuan, konten terlarang), tunggakan, atau permintaan hukum. Data tidak dihapus dan bisa dipulihkan kapan saja.

`POST /admin/businesses/:id/suspend`

```json
{ "reason": "Laporan penipuan dari beberapa pelanggan" }
```

`reason` wajib, 3–500 karakter. Response: `{ id, name, active: false, suspendedAt, suspendReason }`.

| Kondisi | Hasil |
|---|---|
| Berhasil | `200`. Audit `business.suspend` (alasan di `newValues`), email ke semua OWNER |
| Sudah disuspend | `409 business_already_suspended` |
| Business sudah ditutup owner | `409 business_closed` (juga untuk unsuspend dan aktivasi paket manual) |
| Id tidak ada | `404 business_not_found` |
| `reason` kosong | `400 validation_failed` |

`POST /admin/businesses/:id/unsuspend` dengan body opsional `{ "reason": "Sudah klarifikasi" }`. Kolom `suspendedAt` & `suspendReason` dikosongkan; nilai lamanya tersimpan di `oldValues` audit `business.unsuspend`. Belum disuspend → `409 business_not_suspended`.

Baris business dikunci (`FOR UPDATE`) selama perubahan, jadi suspend paralel hanya berhasil sekali.

**Efek suspend** (kolom yang dipakai tetap `Business.active = false`):

| Bagian | Saat disuspend |
|---|---|
| Endpoint `/businesses/:id/...` dan `/outlets/:id/...` | Anggota (owner, admin, staf) → `403 business_suspended`. Orang luar tetap `404` |
| `GET /businesses` (business saya) | Tetap muncul dengan `suspended: true`, supaya frontend bisa menampilkan halaman "usaha dinonaktifkan" |
| Membuat business baru | OWNER business yang disuspend → `403 owner_business_suspended` (mencegah menghindari suspend). Staf tidak terpengaruh |
| Menu & order QR publik | `404`, sama seperti meja tidak ada |
| Realtime | Layar dapur/kasir yang terbuka menerima `business:suspended`, lalu dikeluarkan dari room. Join ulang → `business_suspended` |
| Email pengingat perpanjangan paket | Tidak dikirim. Setelah aktif kembali, pengingat terdekat yang jatuh tempo dikirim |
| Tetap berjalan | Webhook pembayaran yang sedang berlangsung, settlement saldo, `PAST_DUE`/`EXPIRED` paket, antrean penarikan yang sudah diajukan (super admin yang memutuskan memproses atau tidak) |

**Alasan hanya untuk internal.** Email ke owner berbunyi "dinonaktifkan sementara, hubungi tim dukungan" tanpa alasan, dan API tenant tidak mengembalikan alasan. Alasan suspend sering berisi catatan investigasi; penjelasan ke owner dilakukan langsung oleh tim dukungan.

### Aktivasi paket manual

`POST /admin/businesses/:id/subscription`

```json
{ "mode": "PAID", "planCode": "BASIC", "interval": "MONTHLY", "amount": 99000, "method": "BANK_TRANSFER", "paidAt": "2026-12-10T09:30:00+07:00", "reference": "TRF-001" }
```

| Aturan | Detail |
|---|---|
| `mode` | Wajib. `PAID` = owner sudah membayar di luar gateway (pembayaran dicatat, invoice terbit, email ke owner). `COMPLIMENTARY` = tanpa pembayaran, `reason` wajib, tanpa invoice |
| `planCode` | Di-trim dan diubah ke huruf besar |
| `interval` | `MONTHLY` atau `YEARLY` |
| Business tidak ada | `404 business_not_found` |
| Paket/harga tidak aktif atau tidak ada | `404 plan_price_not_found` |
| `PAID` untuk paket `FREE` | `400 plan_price_not_payable` |
| `reference` sudah pernah dicatat | `409 duplicate_payment_reference` |
| Berhasil | `201`, data langganan baru + `payment` + `invoice` (null untuk `COMPLIMENTARY`). Audit `subscription.activate-manual` |

Aturan lengkap (periode disambung untuk `PAID`, isi invoice) di [22 · Paket & Langganan](22-paket-langganan.md#aktivasi-manual-oleh-super-admin).

## Antrean "perlu refund"

### Kapan pembayaran masuk antrean

Pelanggan membayar online, tapi notifikasi `PAID` dari gateway datang **setelah** order sudah dibayar di kasir atau sudah dibatalkan. Satu order tidak boleh punya dua pembayaran `PAID`, jadi pembayaran online itu:

1. Diubah menjadi `CANCELLED`, `providerReference` diisi.
2. `refundRequiredAt` diisi waktu sekarang, `notes` diisi `NEEDS_REFUND: ...`.
3. Audit `payment.needs-refund` (aktor `SYSTEM`).

Uangnya harus dikembalikan manual lewat dashboard gateway atau transfer. Detail alur pembayaran online ada di [25 · Pembayaran & Gateway](25-pembayaran-gateway.md).

| Kolom `Payment` | Arti |
|---|---|
| `refundRequiredAt` | Kapan pembayaran ini ditandai perlu dikembalikan |
| `refundedAt` | Kapan sudah dikembalikan (null = masih terbuka) |
| `refundReference` | Nomor referensi refund |

### Daftar

`GET /admin/payments/needs-refund?status=open`

| `status` | Isi | Urutan |
|---|---|---|
| `open` (default) | `refundedAt` masih kosong | Terlama dulu (paling mendesak) |
| `resolved` | Sudah dikembalikan | Terbaru dulu |

```json
{
  "id": "…",
  "amount": "20000",
  "method": "OTHER",
  "provider": "midtrans",
  "providerReference": "…",
  "notes": "NEEDS_REFUND: dibayar online setelah order dibayar/dibatalkan",
  "refundRequiredAt": "…",
  "refundedAt": null,
  "refundReference": null,
  "order": { "id": "…", "orderNumber": "…", "status": "PLACED", "total": "20000" },
  "outlet": { "id": "…", "name": "Pusat", "business": { "id": "…", "name": "Kopi Senja" } }
}
```

### Tandai sudah dikembalikan

`POST /admin/payments/:id/mark-refunded`

```json
{ "reference": "RFD-123" }
```

| Kondisi | Hasil |
|---|---|
| `reference` kosong / hanya spasi / lebih dari 100 karakter | `400 validation_failed` |
| Pembayaran tidak ada, atau bukan kasus antrean (`refundRequiredAt` kosong) | `404 payment_not_found` |
| Sudah ditandai sebelumnya | `409 already_refunded` |
| Berhasil | `200`, data pembayaran (bentuk sama dengan daftar) dengan `refundedAt` dan `refundReference` terisi. Audit `payment.needs-refund-resolved` |

Update memakai `updateMany` dengan syarat `refundedAt: null`. Kalau dua super admin menandai bersamaan, hanya satu yang berhasil; yang lain mendapat `409`.

### Selesai otomatis

Kalau super admin me-refund dari dashboard gateway dan gateway mengirim notifikasi `REFUNDED` untuk pembayaran yang ada di antrean (status `CANCELLED`, `refundRequiredAt` terisi, `refundedAt` kosong), pembayaran itu otomatis ditandai selesai:

- `refundedAt` = waktu notifikasi
- `refundReference` = `"Notifikasi refund dari gateway"`
- Audit `payment.needs-refund-resolved` (aktor `SYSTEM`)

### Data lama

Sebelum kolom ini ada, kasus perlu refund hanya ditandai di `notes`. Migration `20261204064900_admin_panel` mengisi `refundRequiredAt = updatedAt` untuk pembayaran dengan `notes LIKE 'NEEDS_REFUND%'`, supaya kasus lama ikut muncul di antrean.

## Audit log

`GET /admin/audit-logs?action=payment.&businessId=…&from=2026-12-01T00:00:00Z`

| Query | Isi |
|---|---|
| `businessId`, `outletId`, `userId` | UUID. Bukan UUID → `400` |
| `entity` | Nama entity persis, mis. `Payment` |
| `entityId` | Id entity persis |
| `action` | **Awalan** nama aksi, mis. `payment.` atau `subscription.expired` |
| `actorType` | `USER` atau `SYSTEM` |
| `from`, `to` | Rentang `createdAt` (inklusif), tanggal/waktu ISO |
| `page`, `pageSize` | Pagination |

Urutan: terbaru dulu. Setiap baris membawa `user` (`id`, `name`, `email`), `business` (`id`, `name`), dan `outlet` (`id`, `name`), atau `null`.

## User

| Endpoint | Catatan |
|---|---|
| `GET /admin/users?search=&page=&pageSize=` | Cari email/nama (tidak peka huruf besar). Hanya kolom aman (`publicUserSelect`), tanpa `passwordHash`. Termasuk `deletionScheduledAt` (menunggu dihapus) dan `deletedAt` (sudah dianonimkan) |
| `PATCH /admin/users/:id/status` | Body `{ "active": false, "reason": "…" }` (`reason` opsional, 3–500 karakter). Menonaktifkan user langsung mencabut semua refresh token-nya dan memutus koneksi realtime-nya. Tercatat di audit `user.deactivate` / `user.activate`; status yang sama tidak menulis audit baru. Akun yang sudah dihapus → `409 user_deleted` |

Aturan dan kode error (`cannot_change_own_status`, `cannot_change_super_admin`, `user_not_found`) dijelaskan di [08 · Otorisasi & Admin](08-otorisasi-admin.md#modul-admin).

## Pemicu job

Kedua job ini juga berjalan otomatis di scheduler. Endpoint ini untuk menjalankannya sekarang juga (misalnya saat uji coba). Lihat [30 · Job Terjadwal](30-job-terjadwal.md).

| Endpoint | Menjalankan | Response `data` |
|---|---|---|
| `POST /admin/balances/settle` | `settleDueBalances()`: settlement saldo outlet yang sudah jatuh tempo | `{ settled, debited }` |
| `POST /admin/subscriptions/run-jobs` | `runSubscriptionJobs()`: kedaluwarsa, past due, dan pengingat langganan | `{ expired, pastDue, reminded }` |

## Rekening & penarikan dana

Route-nya dipasang di router admin, tapi aturan lengkapnya ada di [26 · Saldo & Penarikan](26-saldo-penarikan.md).

| Endpoint | Fungsi |
|---|---|
| `GET /admin/bank-accounts` | Antrean rekening, mis. `?status=PENDING_VERIFICATION` |
| `POST /admin/bank-accounts/:id/verify` | Verifikasi rekening |
| `POST /admin/bank-accounts/:id/reject` | Tolak rekening |
| `GET /admin/withdrawals` | Antrean penarikan, mis. `?status=PENDING`. Bisa juga `from`, `to` (waktu pengajuan) |
| `POST /admin/withdrawals/:id/process` | Mulai memproses penarikan |
| `POST /admin/withdrawals/:id/complete` | Tandai sudah ditransfer |
| `POST /admin/withdrawals/:id/reject` | Tolak penarikan |
| `POST /admin/withdrawals/:id/fail` | Tandai gagal |

Folder Postman: **23. Rekening & Penarikan Dana** (A6–A9, B7–B11) dan **22. Saldo Outlet** (settlement).
