# 26 · Saldo & Penarikan

## Gambaran besar

Uang pembayaran online masuk ke akun payment gateway milik Qrave (lihat [25 · Pembayaran Gateway](25-pembayaran-gateway.md)). Bagian milik setiap outlet dicatat sebagai **saldo outlet**, lalu dicairkan **manual** oleh super admin ke rekening outlet.

| Hal | Aturan |
|---|---|
| Sumber saldo | Hanya pembayaran **online** yang lunas dan dananya masuk ke akun Qrave. Pembayaran atas nama mitra Piti (`Payment.gatewayMerchantId` terisi) dicairkan Piti langsung ke restoran, jadi tidak masuk saldo. Tunai dan pembayaran manual di kasir tidak pernah masuk saldo |
| Dua jenis saldo | `pendingBalance` (masih ditahan) dan `availableBalance` (boleh ditarik) |
| Masa tahan | `BALANCE_HOLD_DAYS` hari (default 2), lalu dipindah oleh job settlement |
| Pencatatan | Ledger append-only `OutletBalanceTransaction` + ringkasan `OutletBalance` (satu row per outlet) |
| Rekening pencairan | Satu rekening aktif per outlet, nomor rekening dienkripsi, diverifikasi super admin |
| Penarikan | Hanya OWNER business, wajib kode OTP email, satu penarikan berjalan per outlet |
| Transfer | Manual oleh super admin, tanpa API payout |

## Saldo outlet

`src/modules/balance/`.

### Jenis entri ledger

| `type` | Dibuat saat | Efek ke saldo |
|---|---|---|
| `PAYMENT_CREDIT` | Pembayaran online `PAID` | `pending` + amount (status `PENDING`), lalu pindah ke `available` saat settlement (status `COMPLETED`) |
| `REFUND_DEBIT` | Pembayaran online di-refund dari dashboard gateway | Lihat [Refund](#refund-pembayaran-online) |
| `WITHDRAWAL_DEBIT` | Owner mengajukan penarikan | `available` − amount |
| `WITHDRAWAL_REVERSAL` | Penarikan ditolak / gagal | `available` + amount |
| `ADJUSTMENT` | Ada di enum, belum dipakai kode | |

Status entri: `PENDING`, `COMPLETED`, `FAILED`, `REVERSED`. Arah debit/kredit ditentukan oleh `type`, `amount` selalu positif.

### Kredit pembayaran online

Dipanggil `payment.service` di dalam transaction pembayaran, saat status gateway `PAID`:

```
1. Kunci row OutletBalance outlet (dibuat dulu bila belum ada)
2. Entri PAYMENT_CREDIT { status: PENDING, amount, reference: nomor order,
                          availableAt: sekarang + BALANCE_HOLD_DAYS hari }
3. pendingBalance += amount
```

### Settlement

`settleDueBalances()`. Dijalankan scheduler setiap `SETTLEMENT_INTERVAL_MINUTES` (lihat [30 · Job Terjadwal](30-job-terjadwal.md)), atau manual oleh super admin.

```
1. Ambil PAYMENT_CREDIT PENDING dengan availableAt ≤ sekarang (maks 500, yang paling lama dulu)
   Per entri, dalam transaction sendiri:
     kunci saldo → ubah status PENDING → COMPLETED
     count 0 (sudah di-settle / di-refund) → lewati
     pendingBalance −= amount, availableBalance += amount
2. Ambil REFUND_DEBIT PENDING (utang refund, maks 500, yang paling lama dulu)
   Per entri: kunci saldo, availableBalance cukup → status COMPLETED, availableBalance −= amount
   Saldo belum cukup → dilewati, dicoba lagi di putaran berikutnya
```

Hasil: `{ "settled": 3, "debited": 0 }`.

### Refund pembayaran online

Refund dari dashboard gateway sampai ke Qrave lewat webhook atau sinkron status (lihat [25 · Pembayaran Gateway](25-pembayaran-gateway.md#hasil-dari-gateway-applyordergatewayresult)). `debitRefundedPayment()` mengunci saldo **dulu**, baru membaca kreditnya:

| Kondisi | Efek | Hasil |
|---|---|---|
| Tidak ada `PAYMENT_CREDIT`, kredit sudah `REVERSED`, atau sudah ada `REFUND_DEBIT` | Tidak ada perubahan (pembayaran lama / notifikasi duplikat) | `null` |
| Kredit masih `PENDING` | Kredit → `REVERSED`, `pendingBalance` − amount, `REFUND_DEBIT` `COMPLETED` | `REVERSED_PENDING` |
| Kredit sudah cair, `availableBalance` cukup | `availableBalance` − amount, `REFUND_DEBIT` `COMPLETED` | `DEBITED` |
| Kredit sudah cair, saldo tidak cukup (sudah ditarik) | `REFUND_DEBIT` `PENDING` = **utang**, dilunasi settlement dari pemasukan berikutnya | `OUTSTANDING` |

Selama masih ada utang refund, penarikan diblok (409 `outstanding_refund`).

Refund tunai di kasir (item dibatalkan setelah lunas) **tidak** mengubah saldo, walaupun order-nya dibayar online. Uangnya keluar dari laci kasir, bukan dari gateway.

### Penjaga konsistensi

- **Row lock.** Semua perubahan saldo mengunci row `OutletBalance` (`SELECT ... FOR UPDATE`). Row dibuat dengan `INSERT ... ON CONFLICT DO NOTHING`, jadi aman bila dua kredit pertama datang bersamaan.
- **Pindah status bersyarat.** Entri hanya pindah dari status tertentu (`updateMany ... where status = PENDING`). `count = 0` berarti sudah diproses pihak lain. Dua settlement paralel tidak memindah dana dua kali.
- **CHECK constraint.** `availableBalance >= 0` dan `pendingBalance >= 0` di database, pengaman kedua selain row lock.
- **Unique parsial** `[paymentId, type]`: satu Payment hanya bisa dikredit dan didebit sekali per jenis.

### Endpoint

| Method | Path | Akses | Catatan |
|---|---|---|---|
| GET | `/outlets/:outletId/balance` | OWNER/ADMIN business, MANAGER outlet | Ringkasan saldo |
| GET | `/outlets/:outletId/balance/transactions` | OWNER/ADMIN business, MANAGER outlet | Mutasi, terbaru dulu. Query: `page`, `pageSize` (maks 100), `type`, `status`, `from`, `to` |
| POST | `/admin/balances/settle` | SUPER_ADMIN | Jalankan settlement sekarang |

`CASHIER` dan `KITCHEN_STAFF` mendapat 403. Pembagian role ada di [21 · Multi-tenant](21-multi-tenant.md).

```json
{
  "success": true,
  "data": {
    "availableBalance": "100000",
    "pendingBalance": "23100",
    "outstandingRefund": "0",
    "currency": "IDR",
    "nextSettlementAt": "2026-12-06T03:00:00.000Z"
  }
}
```

`outstandingRefund` = jumlah utang refund. `nextSettlementAt` = `availableAt` kredit pending terdekat, `null` bila tidak ada. Outlet yang belum pernah menerima pembayaran online mendapat saldo 0 (row belum ada).

## Rekening pencairan

`src/modules/bank-account/`.

| Method | Path | Akses | Catatan |
|---|---|---|---|
| GET | `/outlets/:outletId/bank-account` | OWNER/ADMIN business, MANAGER outlet | Rekening terbaru yang bukan `INACTIVE`, nomor ter-mask. `null` bila belum ada |
| PUT | `/outlets/:outletId/bank-account` | Hanya OWNER business | Tambah / ganti rekening. Wajib OTP `BANK_ACCOUNT` |
| GET | `/admin/bank-accounts` | SUPER_ADMIN | Nomor lengkap. Query: `page`, `pageSize`, `status` |
| POST | `/admin/bank-accounts/:id/verify` | SUPER_ADMIN | `PENDING_VERIFICATION` → `VERIFIED` |
| POST | `/admin/bank-accounts/:id/reject` | SUPER_ADMIN | Body `{ "reason" }` (3–500 karakter). `PENDING_VERIFICATION` → `REJECTED` |

Request `PUT`:

```json
{ "bankName": "BCA", "accountName": "Budi Santoso", "accountNumber": "123-456 7890", "otpCode": "123456" }
```

`accountNumber` dibersihkan dari spasi dan strip, lalu harus 5–20 digit. Respons:

```json
{
  "success": true,
  "data": {
    "id": "...", "bankName": "BCA", "accountName": "Budi Santoso",
    "accountNumberMasked": "******7890", "status": "PENDING_VERIFICATION",
    "verifiedAt": null, "rejectionReason": null, "createdAt": "..."
  }
}
```

### Aturan

| Aturan | Detail |
|---|---|
| Satu rekening aktif per outlet | Aktif = `PENDING_VERIFICATION` atau `VERIFIED`. Dijaga unique index parsial di database |
| Ganti rekening | Selalu membuat row baru. Rekening lama → `INACTIVE` (riwayat tetap ada). Rekening baru mulai dari `PENDING_VERIFICATION`, jadi verifikasi diulang |
| Saat ada penarikan berjalan | Ganti rekening ditolak 409 `withdrawal_in_progress` |
| Verifikasi | Manual oleh super admin. Hanya dari `PENDING_VERIFICATION`. Sudah diproses / sudah diganti owner → 409 `invalid_status` |
| Notifikasi | Owner mendapat email saat rekening diubah, diverifikasi, atau ditolak |

### Enkripsi nomor rekening

- Disimpan terenkripsi **AES-256-GCM** (`src/lib/crypto.ts`), format `v1.<iv>.<tag>.<data>` (base64url). GCM juga mendeteksi data yang diubah.
- Kunci dari env `DATA_ENCRYPTION_KEY` (32 byte, base64). Cara membuat dan aturannya ada di [02 · Konfigurasi](02-konfigurasi.md). **Kunci hilang = semua nomor rekening tidak bisa dibaca lagi.**
- Owner dan manager hanya pernah menerima nomor ter-mask (`******7890`). Super admin menerima nomor lengkap untuk dicek dan ditransfer.

## Penarikan dana

`src/modules/withdrawal/`.

| Method | Path | Akses | Catatan |
|---|---|---|---|
| GET | `/outlets/:outletId/withdrawals` | OWNER/ADMIN business, MANAGER outlet | Riwayat, terbaru dulu. Query: `page`, `pageSize`, `status`, `from`, `to` (ISO 8601 dengan zona waktu, rentang `requestedAt`; `from` inklusif, `to` eksklusif) |
| POST | `/outlets/:outletId/withdrawals` | Hanya OWNER business | Ajukan. Wajib OTP `WITHDRAWAL`. 201 |
| GET | `/admin/withdrawals` | SUPER_ADMIN | Antrean, yang paling lama diajukan dulu. Nomor rekening lengkap. Query sama seperti di atas |
| POST | `/admin/withdrawals/:id/process` | SUPER_ADMIN | `PENDING` → `PROCESSING` |
| POST | `/admin/withdrawals/:id/complete` | SUPER_ADMIN | Body `{ "transferReference" }` (3–100 karakter) |
| POST | `/admin/withdrawals/:id/reject` | SUPER_ADMIN | Body `{ "reason" }` (3–500 karakter) |
| POST | `/admin/withdrawals/:id/fail` | SUPER_ADMIN | Body `{ "reason" }` (3–500 karakter) |

Request ajukan (rupiah bulat):

```json
{ "amount": 1000000, "otpCode": "123456" }
```

Respons (`WITHDRAWAL_FEE=5000`):

```json
{
  "success": true,
  "data": {
    "id": "...", "amount": "1000000", "adminFee": "5000", "netAmount": "995000",
    "status": "PENDING", "transferReference": null, "failureReason": null,
    "requestedAt": "...", "processedAt": null, "completedAt": null,
    "requestedBy": { "id": "...", "name": "Budi" },
    "bankAccount": { "bankName": "BCA", "accountName": "Budi Santoso", "accountNumberMasked": "******7890" }
  }
}
```

### Alur ajukan

```
1. amount < max(WITHDRAWAL_MIN_AMOUNT, WITHDRAWAL_FEE + 1)   → 400 amount_too_small
2. verifyOtp (DI LUAR transaction)                           → 400 otp_invalid
3. Transaction, outlet dikunci:
   a. Rekening aktif tidak ada / belum VERIFIED              → 409 bank_account_not_verified
   b. Sudah ada penarikan PENDING / PROCESSING                → 409 withdrawal_in_progress
   c. Buat Withdrawal { amount, adminFee: WITHDRAWAL_FEE, netAmount: amount − fee }
   d. Kunci saldo. Ada utang refund                           → 409 outstanding_refund
      availableBalance < amount                               → 409 insufficient_balance
      Entri WITHDRAWAL_DEBIT (PENDING), availableBalance −= amount
   e. consumeOtp (kode baru dianggap terpakai di sini)
   f. Audit withdrawal.request
4. Setelah commit: email ke owner
```

Error apa pun di langkah 3 membatalkan semuanya, termasuk pemakaian kode OTP. Jadi kalau saldo kurang, kode yang sama masih bisa dipakai lagi.

### Status

```
PENDING ──process──► PROCESSING ──complete──► COMPLETED
   │                     │
   └─reject─► REJECTED   └─fail─► FAILED
complete juga boleh langsung dari PENDING.
```

| Aksi | Dari | Ke | Efek saldo |
|---|---|---|---|
| `process` | `PENDING` | `PROCESSING` | `processedAt` diisi |
| `complete` | `PENDING`, `PROCESSING` | `COMPLETED` | `WITHDRAWAL_DEBIT` → `COMPLETED`. `completedAt`, `transferReference` diisi |
| `reject` | `PENDING` | `REJECTED` | `WITHDRAWAL_DEBIT` → `REVERSED` + entri `WITHDRAWAL_REVERSAL`, `availableBalance` kembali. `failureReason` diisi |
| `fail` | `PROCESSING` | `FAILED` | Sama seperti `reject` |

Status di luar kolom "Dari" → 409 `invalid_status`. Perpindahan status dilakukan bersyarat (`where status in from`), jadi aksi yang sama tidak bisa diproses dua kali. Setiap aksi dicatat di audit log (`withdrawal.<aksi>`).

`transferReference` adalah nomor referensi transfer bank yang diisi super admin saat menandai selesai. Nomor ini ikut dikirim di email ke owner dan tampil di riwayat penarikan outlet.

### Penjaga konsistensi

- Ganti rekening dan ajukan penarikan untuk outlet yang sama **antre** di lock row outlet.
- Unique index parsial: satu penarikan `PENDING`/`PROCESSING` per outlet.
- Dua request paralel dengan kode OTP yang sama: hanya satu yang berhasil, saldo dipotong sekali.

Kolom `provider`, `gatewayWithdrawalId`, dan `gatewayFeeReference` di tabel `Withdrawal` belum diisi kode. Semua penarikan saat ini manual.

## Kode OTP email

`src/modules/otp/`. Melindungi dua aksi sensitif: ganti rekening (`BANK_ACCOUNT`) dan tarik dana (`WITHDRAWAL`).

| Method | Path | Akses | Catatan |
|---|---|---|---|
| POST | `/auth/otp` | Login | Body `{ "purpose": "WITHDRAWAL" \| "BANK_ACCOUNT" }`. Kirim kode ke email user. 204. Rate limit `emailLimiter` (5 per 15 menit per IP) |

| Aturan | Nilai |
|---|---|
| Panjang kode | 6 digit |
| Berlaku | 10 menit (`OTP_TTL_MINUTES`) |
| Salah tebak maksimal | 5 kali (`OTP_MAX_ATTEMPTS`), lalu kode hangus walaupun kode benar dimasukkan setelahnya |
| Jeda minta ulang | 60 detik per user per tujuan. Lebih cepat → 429 `too_many_requests` |
| Terikat tujuan | Kode `WITHDRAWAL` tidak bisa dipakai untuk `BANK_ACCOUNT`, dan sebaliknya |
| Kode baru | Kode lama untuk tujuan yang sama langsung hangus |
| Sekali pakai | Ya |
| Gagal kirim email | Error dikembalikan ke user (bukan best effort) |

Kode disimpan sebagai HMAC-SHA256 (kunci `JWT_SECRET`) dari `userId:purpose:kode` di tabel `OneTimeCode`.

Error saat kode dipakai: 400 `otp_invalid`, dengan `fields.otpCode` berisi `invalid` (plus `remainingAttempts`) atau `expired` (kedaluwarsa, sudah dipakai, atau jatah salah habis).

### Kenapa HMAC, bukan SHA-256 biasa?

Kode 6 digit hanya punya 1 juta kombinasi. Hash polos mudah ditebak semua bila database bocor. HMAC dengan kunci server dan `scope` (user + tujuan) membuat hash kode yang sama berbeda antar user dan tujuan.

### Kenapa verifikasi dipisah dari pemakaian?

| Langkah | Fungsi | Di mana | Alasan |
|---|---|---|---|
| 1 | `verifyOtp` | **Di luar** transaction aksi | Salah tebak tetap tercatat walaupun aksinya gagal dan di-rollback |
| 2 | `consumeOtp` | **Di dalam** transaction aksi | Aksi gagal → kode tidak jadi terpakai. Dua request paralel → hanya satu yang lolos (`updateMany where usedAt = null`) |

## Notifikasi email ke owner

`notifyBusinessOwners()` di `src/lib/notify.ts` mengirim email (template `notification`) ke **semua OWNER aktif** business. Best effort: gagal kirim hanya dicatat di log. Dipanggil **setelah** transaction commit. Nominal diformat `rupiah()` (mis. `Rp1.000.000`).

| Kejadian | Judul email |
|---|---|
| Rekening ditambah / diganti | Rekening pencairan diubah |
| Rekening diverifikasi | Rekening pencairan terverifikasi |
| Rekening ditolak | Rekening pencairan ditolak (beserta alasan) |
| Penarikan diajukan | Penarikan dana diajukan |
| Penarikan selesai | Penarikan dana berhasil (beserta nomor referensi transfer) |
| Penarikan ditolak | Penarikan dana ditolak |
| Penarikan gagal | Penarikan dana gagal |

Email "diubah" dan "diajukan" memuat peringatan agar owner segera mengganti password bila tidak melakukan aksi tersebut.

## Konfigurasi

| Env | Default | Fungsi |
|---|---|---|
| `BALANCE_HOLD_DAYS` | `2` | Masa tahan kredit online sebelum cair. `0` = langsung cair di settlement berikutnya |
| `SETTLEMENT_INTERVAL_MINUTES` | `60` | Interval job berkala. `0` = tidak jalan otomatis |
| `DATA_ENCRYPTION_KEY` | wajib | Kunci AES-256 nomor rekening |
| `WITHDRAWAL_MIN_AMOUNT` | `50000` | Minimal penarikan (rupiah) |
| `WITHDRAWAL_FEE` | `0` | Biaya flat per penarikan (rupiah) |

Detail di [02 · Konfigurasi](02-konfigurasi.md).

## Postman & test

| Folder Postman | Isi |
|---|---|
| 22. Saldo Outlet | Setelah folder 21 (order online `PAID`). Set `BALANCE_HOLD_DAYS=0` di server agar settlement langsung cair |
| 23. Rekening & Penarikan Dana | Jalankan manual setelah folder 22. Salin kode dari email ke variable `otpCode`. Untuk uji lokal set `WITHDRAWAL_MIN_AMOUNT=10000` |

Test otomatis: `tests/balance.test.ts` (kredit, settlement, refund, akses) dan `tests/withdrawal.test.ts` (OTP, rekening, penarikan, request paralel). Lihat [15 · Testing](15-testing.md).
