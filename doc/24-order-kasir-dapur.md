# 24 · Order, Kasir & Dapur

## Gambaran besar

Order datang dari dua sumber (`source`), dengan status awal yang berbeda:

| | POS (kasir) | QR (pelanggan scan QR meja) |
|---|---|---|
| Endpoint | `POST /outlets/:outletId/orders` | `POST /public/tables/:qrToken/orders` |
| Login | Ya, MANAGER/CASHIER (+ OWNER/ADMIN) | Tidak |
| `source` | `POS` | `QR` |
| `orderType` | `DINE_IN` atau `TAKEAWAY` | Selalu `DINE_IN`, di meja dari token |
| Status awal | **`PLACED`**: langsung masuk dapur, bayar belakangan | **`PENDING_PAYMENT`**: masuk dapur setelah dibayar |
| `createdById` | User kasir | `null` |

Setelah itu alurnya sama: dapur memasak lewat tiket, kasir mencatat pembayaran, dan order selesai (`COMPLETED`) hanya kalau sudah lunas.

Semua nominal uang memakai `Decimal` dan dikirim sebagai **string** di JSON (`"85470"`).

Kode: `src/modules/order`, `src/modules/payment` (pembayaran manual & refund), `src/modules/kitchen`. Postman: folder **12. Order POS**, **13. Order QR (Publik)**, **14. Pembayaran Manual**, **16. Dapur (KDS)**, **26. Menu Habis & Refund Tunai**.

## Endpoint

| Method | Path | Siapa | Catatan |
|---|---|---|---|
| `GET` | `/outlets/:outletId/orders` | Semua staf outlet | Paginated. Query: `search` (nomor order, boleh sebagian, mis. `0012`), `status`, `tableId`, `from`, `to` (ISO 8601, rentang `createdAt`), `needsAttention` |
| `GET` | `/outlets/:outletId/orders/:orderId` | Semua staf outlet | Detail: meja, pembuat, item + modifier, payment |
| `POST` | `/outlets/:outletId/orders` | MANAGER, CASHIER | Order POS → 201 |
| `PATCH` | `/outlets/:outletId/orders/:orderId/status` | Semua staf outlet | `{ status }`: `IN_PREPARATION`, `READY`, `SERVED`, `COMPLETED` |
| `POST` | `/outlets/:outletId/orders/:orderId/cancel` | MANAGER, CASHIER | `{ reason }` (3–300 karakter). `IN_PREPARATION` hanya MANAGER |
| `POST` | `/outlets/:outletId/orders/:orderId/items` | MANAGER, CASHIER | `{ items }`. Tambah item ke order yang **belum dibayar** (open bill). Lihat [di bawah](#tambah-item-open-bill) |
| `PUT` | `/outlets/:outletId/orders/:orderId/discount` | MANAGER | `{ type, value, reason }`. Diskon manual untuk order yang belum dibayar. Lihat [di bawah](#diskon-manual) |
| `DELETE` | `/outlets/:outletId/orders/:orderId/discount` | MANAGER | Hapus diskon |
| `POST` | `/outlets/:outletId/orders/:orderId/void-items` | MANAGER, CASHIER | `{ reason, itemIds }`. Hapus item dari order yang **belum dibayar**, total dihitung ulang. Lihat [di bawah](#hapus-item-dari-order-yang-belum-dibayar) |
| `POST` | `/outlets/:outletId/orders/:orderId/payments` | MANAGER, CASHIER | Catat pembayaran manual → 201 |
| `POST` | `/outlets/:outletId/payments/:paymentId/refund` | MANAGER | Refund penuh pembayaran manual |
| `POST` | `/outlets/:outletId/orders/:orderId/cash-refunds` | MANAGER | Refund tunai per item → 201 |
| `GET` | `/outlets/:outletId/kitchen/tickets` | Semua staf outlet | Butuh fitur `kds` |
| `PATCH` | `/outlets/:outletId/kitchen/tickets/:ticketId` | MANAGER, KITCHEN_STAFF | `{ status }` untuk semua item tiket |
| `PATCH` | `/outlets/:outletId/kitchen/tickets/:ticketId/items/:itemId` | MANAGER, KITCHEN_STAFF | `{ status }` untuk satu item |
| `POST` | `/outlets/:outletId/kitchen/tickets/:ticketId/items/:itemId/unavailable` | MANAGER, KITCHEN_STAFF | Item tidak bisa dibuat |
| `POST` | `/public/tables/:qrToken/orders` | Publik | Order QR → 201 |
| `GET` | `/public/tables/:qrToken/orders/:orderId` | Publik | Hanya order milik meja token itu |

"MANAGER, CASHIER" dan seterusnya selalu termasuk OWNER/ADMIN business pemilik outlet (`requireOutletRole` meloloskan anggota business). Endpoint publik memakai `publicLimiter` (120 request/menit per IP) dan aturan 404 dari `resolvePublicTable()`. Lihat [23 · Katalog & Menu](23-katalog-menu.md#menu-qr-publik).

## Membuat order

### Order POS

```json
POST /api/v1/outlets/:outletId/orders
{
  "orderType": "DINE_IN",
  "tableId": "…",
  "customerName": "Budi",
  "notes": "…",
  "items": [
    { "productId": "…", "quantity": 2, "notes": "Less ice", "modifierOptionIds": ["…"] },
    { "productId": "…", "variantId": "…", "quantity": 1 }
  ]
}
```

| Field | Aturan |
|---|---|
| `items` | 1–50 baris |
| `items[].quantity` | 1–99 |
| `items[].modifierOptionIds` | Maksimal 20, tanpa duplikat. Setiap opsi dihitung quantity 1 |
| `items[].notes`, `notes` | 1–500 karakter |
| `customerName` | 1–100 karakter |
| `tableId` | Opsional. `TAKEAWAY` + `tableId` → `400 validation_failed`. Meja tidak aktif atau milik outlet lain → `400 invalid_reference` |

Order QR memakai body yang sama tanpa `orderType` dan `tableId`: `{ customerName?, notes?, items }`.

### Langkah di server (`createOrder`, satu transaction)

```
1. Ambil produk yang SAAT INI bisa dijual di outlet (aturan sama dengan menu)
2. Validasi semua item → kumpulkan error → 400 invalid_order_items bila ada
3. Ambil charge setting outlet yang berlaku sekarang → hitung harga (priceOrder)
4. Nomor order: nextCounter(ORDER, tanggal bisnis) → "ORD-261204-0001"
5. Simpan order + item + modifier (semua snapshot)
6. Status PLACED (POS) → langsung buat tiket dapur
7. Audit "order.create"
Setelah commit: kirim tiket ke layar dapur (realtime)
```

Nama produk, nama varian, harga, nama & harga modifier, serta tarif pajak/service **disalin** ke order. Mengubah katalog atau charge setting tidak mengubah order lama.

### Validasi item

Semua kesalahan item dikumpulkan dulu, lalu dikirim **sekaligus** dalam satu respons `400 invalid_order_items`. Client bisa menandai semua baris yang bermasalah sekaligus.

```json
{
  "error": {
    "code": "invalid_order_items",
    "message": "Some items cannot be ordered",
    "fields": {
      "items.0.productId": ["not_available"],
      "items.1.variantId": ["required"],
      "items.2.variantId": ["not_allowed"],
      "items.3.modifierOptionIds": ["selection_out_of_range:Gula:1-1"]
    }
  }
}
```

| Field | Pesan | Arti |
|---|---|---|
| `items.N.productId` | `not_available` | Produk tidak dijual di outlet ini (nonaktif, kategori nonaktif, belum diberi harga aktif, atau milik business lain) |
| `items.N.productId` | `sold_out` | Produk ditandai habis hari ini, atau stoknya 0 |
| `items.N.variantId` | `required` | Produk punya varian, tapi `variantId` tidak dikirim |
| `items.N.variantId` | `not_available` | Varian tidak ditemukan atau belum punya harga aktif di outlet |
| `items.N.variantId` | `sold_out` | Varian ditandai habis hari ini, atau stoknya 0 |
| `items.N.productId` / `items.N.variantId` | `insufficient_stock:<sisa>` | Jumlah semua baris barang ini melebihi sisa stok. Lihat [37 · Stok](37-stok.md) |
| `items.N.variantId` | `not_allowed` | Produk tidak punya varian, tapi `variantId` dikirim |
| `items.N.modifierOptionIds` | `option_not_available:<optionId>` | Opsi tidak aktif, atau group-nya tidak terpasang di produk |
| `items.N.modifierOptionIds` | `selection_out_of_range:<nama group>:<min>-<max>` | Jumlah opsi yang dipilih dari group itu di luar `minSelection`–`maxSelection` |

Aturan `min`/`max` dicek untuk setiap group aktif yang terpasang dan punya opsi aktif, termasuk group yang tidak dipilih sama sekali. Jadi group dengan `minSelection: 1` yang tidak dipilih menghasilkan `selection_out_of_range`.

Tanda habis dijelaskan di [23 · Katalog & Menu](23-katalog-menu.md#tanda-habis-sold-out).

## Perhitungan harga

Pricing engine ada di `src/modules/order/order.pricing.ts` dan berupa fungsi murni (tanpa database), supaya mudah dites (`tests/order.pricing.test.ts`).

```
1. unitPrice   = harga dasar (produk / varian) + total priceAdjustment modifier
   subtotal    = unitPrice × quantity
2. base        = subtotal order − diskon
3. service     = dari base
     ADDED    : base × rate%                   → menambah total
     INCLUDED : porsi di dalam base            → tidak menambah total
4. pajak       = ADDED    : (base + service ADDED) × rate%  → menambah total
                 INCLUDED : porsi di dalam base             → tidak menambah total
5. total       = base + service (jika ADDED) + pajak (jika ADDED)
```

- Mode `NONE` atau rate `0` → nominal 0.
- Porsi `INCLUDED` dihitung `base × rate / (100 + rate)`. Contoh: 110.000 dengan pajak 10% INCLUDED → pajak 10.000, total tetap 110.000.
- **Hanya nominal service dan pajak yang dibulatkan** ke rupiah utuh, `ROUND_HALF_UP` (`calcCharge` → `roundIDR` di `src/lib/money.ts`).
- Tarif diambil dari charge setting outlet yang berlaku saat order dibuat (`PUT /outlets/:outletId/charge-setting`, MANAGER; lihat [21 · Multi-tenant](21-multi-tenant.md)). Mode, nama, tarif, dan nominalnya disimpan di order (`taxMode`, `taxName`, `taxRate`, `taxAmount`, `serviceCharge*`).
- Saat order dibuat, diskon belum dipakai, jadi `discountAmount` selalu 0. Parameter diskon dipakai saat menghitung ulang untuk refund tunai.

| Contoh | Subtotal | Service | Pajak | Total |
|---|---|---|---|---|
| Service ADDED 5%, pajak ADDED 10% | 100.000 | 5.000 | 10.500 | 115.500 |
| Pajak INCLUDED 10% | 110.000 | 0 | 10.000 | 110.000 |
| Service INCLUDED 5%, pajak ADDED 10% | 105.000 | 5.000 | 10.500 (dari base saja) | 115.500 |
| Pembulatan: service ADDED 5%, pajak ADDED 10% | 33.333 | 1.667 (dari 1.666,65) | 3.500 | 38.500 |

## Tambah item (open bill)

`POST /api/v1/outlets/:outletId/orders/:orderId/items`, body `{ "items": [ … ] }` dengan format item yang sama seperti saat membuat order (1–50 item). Untuk pelanggan dine-in yang memesan lagi sebelum membayar. Kasir ke atas. Mendukung header `Idempotency-Key` (lihat [10](10-referensi-api.md#header-idempotency-key-aman-dikirim-ulang)).

```
1. Lock order. CANCELLED/COMPLETED → 409 order_not_editable;
   sudah punya pembayaran PAID → 409 order_already_paid (buat order baru untuk tambahan)
2. Validasi item terhadap katalog (aturan sama dengan order baru: habis, varian, modifier)
3. Item baru memakai harga katalog SAAT INI; pajak & service memakai snapshot order
4. Total order dihitung ulang dari semua item yang berlaku (termasuk aturan diskon)
5. Order yang sudah masuk dapur → tiket dapur BARU berisi item tambahan saja.
   Order READY/SERVED kembali ke IN_PREPARATION.
   Order QR yang belum dibayar (PENDING_PAYMENT) belum punya tiket; saat lunas,
   tiketnya berisi semua item (kecuali yang dihapus / tidak tersedia).
6. Checkout online yang masih PENDING ditutup (nominal berubah)
7. Audit order.add-items; setelah commit: kitchen:ticket, cashier:order-updated
```

Respons: detail order (200).

## Diskon manual

`PUT /api/v1/outlets/:outletId/orders/:orderId/discount`. Hanya MANAGER (dan OWNER/ADMIN), untuk order yang **belum dibayar**. Diskon baru menggantikan diskon sebelumnya. `DELETE` pada path yang sama menghapus diskon.

```json
{ "type": "PERCENT", "value": 10, "reason": "Pelanggan tetap" }
{ "type": "AMOUNT", "value": 5000, "reason": "Promo pembukaan" }
```

| `type` | `value` | Perilaku |
|---|---|---|
| `PERCENT` | > 0 sampai 100, maksimal 2 desimal | `subtotal × value%`, dibulatkan ke rupiah. **Ikut menyesuaikan** saat item ditambah, dihapus, atau direfund |
| `AMOUNT` | > 0, maksimal 2 desimal | Nominal tetap. Melebihi subtotal → `400 discount_exceeds_subtotal`. Bila subtotal turun di bawahnya (item dihapus), diskon dibatasi sebesar subtotal |

Diskon dipotong **sebelum** service dan pajak (lihat [Perhitungan harga](#perhitungan-harga)). Contoh: Kopi 20.000 + Teh 10.000, PB1 10%, diskon 10% → subtotal 30.000, diskon 3.000, pajak 2.700, total **29.700**.

Order menyimpan `discountType`, `discountRate` (khusus `PERCENT`), `discountAmount`, `discountReason`, dan `discountedById`. Struk menampilkan `Diskon 10%` atau `Diskon`. Audit: `order.discount` / `order.discount-remove`. Setelah commit, kasir menerima `cashier:order-updated`.

Refund tunai per item memakai aturan diskon yang sama untuk menghitung total sisa, jadi nominal refund ikut memperhitungkan diskon.

## Nomor order

Format `ORD-YYMMDD-NNNN`, berurutan **per outlet per tanggal bisnis** (timezone outlet). Tiket dapur memakai pola yang sama: `KT-YYMMDD-NNNN`. Kode di `src/lib/counter.ts`.

```
businessDate("Asia/Jakarta")          → "2026-12-04"
nextCounter(tx, outletId, "ORDER", d)  → 7
formatCounterNumber("ORDER", d, 7)     → "ORD-261204-0007"
```

Counter disimpan di tabel `OutletCounter` (unik per `outletId` + `type` + `date`). Nomor baru mulai dari 1 setiap tanggal bisnis berganti.

### Kenapa `INSERT ... ON CONFLICT`?

Dua kasir bisa membuat order di detik yang sama. `nextCounter` menaikkan counter dengan satu query `INSERT ... ON CONFLICT DO UPDATE SET lastValue = lastValue + 1 RETURNING lastValue`, di dalam transaction yang sama dengan pembuatan order. Database yang menjamin tidak ada nomor ganda untuk request paralel. Kalau order gagal dibuat, kenaikan counter ikut di-rollback.

## Status order

State machine ada di `src/modules/order/order.status.ts`, satu-satunya sumber aturan transisi.

```
PENDING_PAYMENT ─(bayar)─► PLACED ─► IN_PREPARATION ─► READY ─► SERVED ─► COMPLETED
       │                     │             │             └──(takeaway)───► COMPLETED
       └────────► CANCELLED ◄┴─────────────┘
```

| Dari | Boleh ke |
|---|---|
| `PENDING_PAYMENT` | `PLACED`, `CANCELLED` |
| `PLACED` | `IN_PREPARATION`, `CANCELLED` |
| `IN_PREPARATION` | `READY`, `CANCELLED` |
| `READY` | `SERVED`, `COMPLETED` |
| `SERVED` | `COMPLETED` |
| `COMPLETED`, `CANCELLED` | (final) |

Siapa yang mengubah status:

| Status tujuan | Lewat |
|---|---|
| `PLACED` | Pembayaran (kasir atau online). **Tidak bisa** lewat `PATCH .../status` (`400 validation_failed`) |
| `IN_PREPARATION`, `READY` | Otomatis dari dapur (lihat [Dapur](#dapur-kds)), atau manual `PATCH .../status` |
| `SERVED`, `COMPLETED` | Manual `PATCH .../status` |
| `CANCELLED` | `POST .../cancel`, refund penuh, atau refund tunai semua item. **Tidak bisa** lewat `PATCH .../status` |

Error `PATCH .../status`:

| Kondisi | Respons |
|---|---|
| Transisi tidak ada di tabel | `409 invalid_status_transition`, `fields.status: ["READY->PLACED"]` |
| Ke `COMPLETED` tapi belum ada payment `PAID` | `409 order_unpaid` |
| Status diubah request lain di antara baca & tulis | `409 conflict` |

Perubahan status memakai optimistic lock: `UPDATE ... WHERE id = ? AND status = <status lama>`. Kalau hasilnya 0 baris, request lain sudah mengubahnya duluan. Perubahan manual tercatat di audit `order.update-status`.

### Membatalkan order

`POST /outlets/:outletId/orders/:orderId/cancel`, body `{ "reason": "Pelanggan pergi" }`.

```
1. Status bukan PENDING_PAYMENT / PLACED / IN_PREPARATION  → 409 invalid_status_transition
2. Status IN_PREPARATION dan pemanggil bukan MANAGER/OWNER/ADMIN → 403 forbidden
3. Sudah ada payment PAID                                   → 409 order_paid (pakai refund)
4. Order → CANCELLED, tiket dapur yang belum selesai ikut CANCELLED
5. Checkout online yang masih PENDING ditutup (CANCELLED)
6. Audit "order.cancel" (reason disimpan sebagai description)
Setelah commit: kirim tiket ke dapur, batalkan transaksi di gateway (best effort)
```

## Pembayaran manual oleh kasir

`POST /outlets/:outletId/orders/:orderId/payments`. Satu order dibayar **lunas sekaligus** dengan satu payment (tanpa split bill). Nominalnya selalu `order.total`.

> **Shift kasir.** Pembayaran **tunai** wajib ada shift kasir yang buka (`409 shift_not_open`). Pembayaran non-tunai dicatat ke shift bila ada. Lihat [32 · Shift Kasir](32-shift-kasir.md).

> **Struk.** Setelah pembayaran tercatat, kasir mencetak struk lewat `POST /outlets/:outletId/orders/:orderId/receipt`. Lihat [31 · Struk & Slip Dapur](31-struk-cetak.md).

> **Kirim ulang dengan aman.** Buat order, catat pembayaran, refund tunai, dan order QR pelanggan menerima header `Idempotency-Key`. Kalau koneksi putus setelah request terkirim, aplikasi kasir cukup mengirim ulang dengan key yang sama: hasilnya respons pertama (header `Idempotent-Replayed: true`), bukan order dobel atau `409 order_already_paid`. Lihat [10 · Idempotency-Key](10-referensi-api.md#header-idempotency-key-aman-dikirim-ulang).

```json
{ "method": "CASH", "cashReceived": 100000 }

201 → {
  "success": true,
  "data": {
    "payment": { "id": "…", "method": "CASH", "status": "PAID", "amount": "85470", "cashReceived": "100000", "changeAmount": "14530", … },
    "order": { "id": "…", "orderNumber": "ORD-261204-0001", "status": "PLACED" }
  }
}
```

| Field | Aturan |
|---|---|
| `method` | `CASH`, `DEBIT_CARD`, `CREDIT_CARD`, `QRIS`, `BANK_TRANSFER`, `OTHER` |
| `cashReceived` | **Wajib** untuk `CASH`, **dilarang** untuk metode lain (`400 validation_failed`) |
| `notes` | Opsional, 1–300 karakter. Mis. kode approval EDC atau nomor referensi transfer |

`QRIS` di sini artinya QRIS statis di kasir, yang dicatat manual. Pembayaran lewat payment gateway dijelaskan di [25 · Pembayaran Gateway](25-pembayaran-gateway.md).

```
1. Lock row order (SELECT ... FOR UPDATE)
2. Status bukan PENDING_PAYMENT/PLACED/IN_PREPARATION/READY/SERVED → 409 order_not_payable
3. Sudah ada payment PAID                       → 409 order_already_paid
4. CASH: cashReceived < total                   → 400 insufficient_cash
         changeAmount = cashReceived − total (dihitung server)
5. Simpan payment PAID (paidAt = sekarang)
6. Tutup checkout online yang masih PENDING (pelanggan sempat buka, lalu bayar di kasir)
7. Order PENDING_PAYMENT → PLACED + buat tiket dapur (order QR yang dibayar di kasir)
   Order lain: status tidak berubah
8. Audit "payment.record"
```

### Kenapa lock order dulu?

Dua kasir bisa menekan "bayar" untuk order yang sama hampir bersamaan. `lockOrder` membuat request kedua antre sampai transaction pertama selesai, lalu membaca data terbaru dan mendapat `409 order_already_paid`. Aturan "1 order = 1 payment PAID" juga dijaga partial unique index di database.

## Refund penuh (pembayaran manual)

`POST /outlets/:outletId/payments/:paymentId/refund`, body `{ "reason": "…" }`, hanya MANAGER ke atas. Uang dikembalikan di kasir. Sistem hanya mencatat. Tambahkan `"returnStock": true` bila barangnya kembali ke stok (berlaku juga untuk refund tunai per item, lihat [37](37-stok.md)).

| Kondisi | Respons |
|---|---|
| Payment tidak ada / milik outlet lain | `404` |
| Status payment bukan `PAID` | `409 payment_not_refundable` |
| Payment lewat gateway (`provider` terisi, atau metode di luar daftar manual) | `409 payment_not_refundable`. Harus di-refund lewat gateway |
| Order sudah pernah direfund tunai sebagian (`refundedAmount > 0`) | `409 order_partially_refunded`. Sisa item dikembalikan lewat refund tunai juga |
| Berhasil | Payment → `REFUNDED`, order → `CANCELLED` **apa pun statusnya** (termasuk `COMPLETED`), tiket dapur yang belum selesai → `CANCELLED`. Audit `payment.refund` |

Refund penuh adalah satu-satunya jalan ke `CANCELLED` yang tidak mengikuti tabel transisi.

### Kenapa `order_partially_refunded`?

Kalau sebagian item sudah dikembalikan tunai, refund penuh akan mengembalikan uang yang sama **dua kali**.

## Refund tunai per item

Dipakai ketika item dibatalkan **setelah order lunas**, misalnya menu ternyata habis. Uang dikembalikan dari laci kasir.

`POST /outlets/:outletId/orders/:orderId/cash-refunds`, hanya MANAGER ke atas.

```json
{ "reason": "Teh habis", "itemIds": ["…"] }

201 → {
  "success": true,
  "data": {
    "refund": { "id": "…", "amount": "11000", "reason": "Teh habis", "createdAt": "…",
                "items": [{ "id": "…", "productName": "Teh", "variantName": null, "quantity": 1 }] },
    "order": { "id": "…", "status": "PLACED", "total": "55000", "refundedAmount": "11000" }
  }
}
```

| Field | Aturan |
|---|---|
| `reason` | 3–300 karakter |
| `itemIds` | Opsional, 1–100 id `OrderItem`, tanpa duplikat. **Tidak dikirim = semua item yang tersisa** |

```
1. Lock row order
2. Belum ada payment PAID, atau order CANCELLED  → 409 order_not_refundable
3. itemIds berisi id yang bukan item order ini   → 404 order_item_not_found
   itemIds berisi item yang sudah di-void         → 409 item_already_voided
4. sebelum  = total − refundedAmount
   sesudah  = total item yang tersisa, dihitung ulang dengan pajak, service, dan diskon order
   amount   = sebelum − sesudah   (tidak pernah negatif)
5. Simpan CashRefund { amount, reason, createdById }
6. Item target: voidedAt = sekarang, cashRefundId = id refund
7. Order.refundedAmount += amount
   Tidak ada item tersisa → order CANCELLED
8. Tiket dapur: semua item tersisa batal → tiket order CANCELLED;
   sebagian → item tiketnya yang belum selesai CANCELLED, status tiket & order dihitung ulang
9. Audit "order.cash-refund"
Setelah commit: kirim tiket ke dapur, event "cashier:order-refunded" ke layar kasir
```

Contoh (pajak 10% ADDED): 2 Kopi + 1 Teh = 50.000 + pajak 5.000 = **55.000**.

| Refund | Sebelum | Sisa dihitung ulang | Amount | `refundedAmount` | Status order |
|---|---|---|---|---|---|
| Teh | 55.000 | 2 Kopi = 40.000 + 4.000 = 44.000 | 11.000 | 11.000 | tetap |
| Sisanya (tanpa `itemIds`) | 44.000 | 0 | 44.000 | 55.000 | `CANCELLED` |

Yang **tidak** berubah:

- Payment aslinya tetap `PAID`, baik pembayaran kasir maupun online.
- Saldo online outlet tidak berubah, karena uangnya keluar dari laci kasir, bukan dari payment gateway. Lihat [26 · Saldo & Penarikan](26-saldo-penarikan.md).
- `Order.total` tetap nilai awal. Yang bertambah `refundedAmount`.

Setelah ada refund tunai, refund penuh pembayaran ditolak (`409 order_partially_refunded`). Laporan mengurangi penjualan dengan total refund tunai. Lihat [27 · Laporan](27-laporan.md).

### Kenapa amount = "sebelum − sisa", bukan harga item?

Pajak dan service dibulatkan per order, bukan per item. Kalau setiap refund memakai harga item + pajaknya sendiri, jumlah semua refund bisa berbeda beberapa rupiah dari yang dibayar. Dengan menghitung ulang total sisa, refund terakhir selalu mengembalikan **seluruh sisanya**, jadi jumlah semua refund tidak pernah melebihi yang dibayar (komentar di `payment.service.ts`).

## Pembayaran online order QR

Ringkasnya: pelanggan bisa membayar order QR (`PENDING_PAYMENT`) secara online lewat payment gateway (`POST /public/tables/:qrToken/orders/:orderId/pay`, butuh fitur `onlinePayment`). Begitu lunas, order menjadi `PLACED` dan tiket dapur dibuat, sama seperti dibayar di kasir. Kalau order dibayar di kasir atau dibatalkan, checkout online yang masih `PENDING` ditutup. Detailnya di [25 · Pembayaran Gateway](25-pembayaran-gateway.md). Postman folder **21. Bayar Online Order QR (Sandbox)**.

## Dapur (KDS)

### Fitur paket

Semua endpoint `/kitchen/...` memakai `requireFeature("kds")`. Paket tanpa fitur `kds` (misalnya FREE) → `403 plan_feature_unavailable`. Lihat [22 · Paket & Langganan](22-paket-langganan.md).

Tiket tetap **dibuat** untuk setiap order yang masuk dapur, apa pun paketnya. Yang dikunci hanya endpoint layar dapur.

### Kapan tiket dibuat

Satu tiket berisi **semua item order** dibuat saat order masuk dapur (`createTicketForOrder`):

| Kejadian | Tiket dibuat |
|---|---|
| Order POS dibuat (langsung `PLACED`) | Ya |
| Order QR dibayar di kasir (`PENDING_PAYMENT` → `PLACED`) | Ya |
| Order QR dibayar online | Ya |
| Order QR baru dibuat (`PENDING_PAYMENT`) | Belum |

Fungsi ini idempotent: kalau order sudah punya tiket, tidak dibuat lagi. Nomor tiket `KT-YYMMDD-NNNN`.

### Melihat tiket

`GET /outlets/:outletId/kitchen/tickets`:

| Query | Hasil |
|---|---|
| (kosong) | Tiket aktif: `PENDING`, `IN_PROGRESS`, dan `READY` yang **ordernya belum** `SERVED`/`COMPLETED`/`CANCELLED` |
| `status=...` | Tiket dengan status itu (`PENDING`, `IN_PROGRESS`, `READY`, `CANCELLED`) |
| `updatedSince=<ISO 8601>` | Semua tiket (status apa pun) yang berubah setelah waktu itu. Untuk polling |

Tiket `READY` tetap tampil selama makanannya belum diambil. Begitu order diubah ke `SERVED` atau `COMPLETED`, tiketnya keluar dari daftar aktif. Tiket itu juga ditandai berubah (`updatedAt`) dan dikirim ulang lewat `kitchen:ticket` dengan `order.status` baru, supaya layar yang memakai polling `updatedSince` maupun realtime bisa menghapusnya. Aturan layar dapur: **hapus tiket berstatus `CANCELLED`, dan tiket `READY` yang `order.status`-nya `SERVED`, `COMPLETED`, atau `CANCELLED`.** Sebelumnya tiket `READY` tidak pernah keluar dari daftar aktif, sehingga di hari ramai (lebih dari 200 tiket) tiket baru tidak terlihat lagi. Ini ditemukan lewat [load test](34-load-test.md).

Urut `sentAt` dari yang terlama, maksimal 200 tiket. Respons berisi `meta.serverTime`, yang diambil **sebelum** query. Pakai nilai itu sebagai `updatedSince` pada polling berikutnya supaya perubahan selama query tidak terlewat. Selain polling, tiket dikirim realtime lewat event `kitchen:ticket`. Lihat [29 · Realtime](29-realtime.md).

Setiap tiket berisi info order (nomor, tipe, sumber, status, nama pelanggan, catatan, meja) dan item (nama produk, varian, catatan, modifier, `unavailableAt`, `voidedAt`).

### Status item

Status item **hanya bisa maju**. Body `PATCH`: `{ "status": "IN_PROGRESS" | "READY" }`.

| Dari | Boleh ke |
|---|---|
| `PENDING` | `IN_PROGRESS`, `READY` (mis. minuman cepat) |
| `IN_PROGRESS` | `READY` |
| `READY`, `CANCELLED` | (final) |

- `PATCH .../tickets/:ticketId` mengubah semua item tiket yang bisa maju ke status itu. Item lain dilewati.
- `PATCH .../tickets/:ticketId/items/:itemId` mengubah satu item.
- Tidak ada item yang bisa maju → `409 invalid_status_transition`. Tiket/item outlet lain → `404`. Kasir → `403`.
- Row tiket di-lock (`FOR UPDATE`) supaya dua koki yang menekan tombol bersamaan antre.

### Status tiket & order diturunkan otomatis

Status tiket **tidak di-set langsung**. Status itu dihitung dari item-itemnya (`deriveTicketStatus`), dengan item `CANCELLED` diabaikan:

| Item yang tidak batal | Status tiket |
|---|---|
| Tidak ada (semua batal) | `CANCELLED` |
| Semua `READY` | `READY` (`completedAt` diisi) |
| Semua `PENDING` | `PENDING` |
| Selain itu | `IN_PROGRESS` |

Setelah status tiket dihitung, status order ikut maju:

| Kondisi | Order |
|---|---|
| Tiket `IN_PROGRESS` atau `READY` | `PLACED` → `IN_PREPARATION` |
| Semua tiket order yang tidak batal `READY` | `IN_PREPARATION` → `READY` |

`SERVED` dan `COMPLETED` tetap di-set manual oleh staf.

Saat order dibatalkan atau di-refund penuh, tiket yang masih `PENDING`/`IN_PROGRESS` (dan item-itemnya) menjadi `CANCELLED`. Tiket yang sudah `READY` dibiarkan.

## Item tidak tersedia di dapur

Dapur menemukan bahan habis setelah order masuk: `POST /outlets/:outletId/kitchen/tickets/:ticketId/items/:itemId/unavailable`, tanpa body, MANAGER/KITCHEN_STAFF.

```
1. Lock tiket
2. Item tiket tidak ada                    → 404
   Item sudah READY / CANCELLED            → 409 invalid_status_transition ("READY->UNAVAILABLE")
3. Item tiket → CANCELLED
4. OrderItem.unavailableAt = sekarang
5. Tandai habis hari ini:
     item bervarian → hanya varian itu
     selain itu     → produknya
   (dilewati kalau produk/varian belum punya harga di outlet)
6. Hitung ulang status tiket & order (item batal diabaikan)
7. Audit "kitchen.item-unavailable"
Setelah commit: "kitchen:ticket" ke dapur, "cashier:attention" ke kasir,
                "menu:sold-out" bila produk/varian ditandai habis
```

Respons: tiket lengkap (200). Contoh: order Kopi + Teh, Kopi ditandai tidak tersedia, lalu Teh `READY` → order `READY`, karena item batal diabaikan.

Tanda habis otomatis mencegah pelanggan berikutnya memesan menu yang sama. Lihat [23 · Katalog & Menu](23-katalog-menu.md#tanda-habis-sold-out).

### Order yang perlu ditindaklanjuti

Kasir perlu menindaklanjuti item yang ditandai dapur (ganti menu atau refund tunai). Daftarnya:

```
GET /api/v1/outlets/:outletId/orders?needsAttention=true
```

| Query | Order yang dikembalikan |
|---|---|
| `needsAttention=true` | Punya minimal satu item dengan `unavailableAt` terisi **dan** `voidedAt` kosong, dan order **tidak** `CANCELLED` (kecuali query `status` diisi) |
| `needsAttention=false` | Tidak punya item seperti itu |

Cara menindaklanjuti tergantung apakah order sudah dibayar:

| Kondisi order | Tindakan | Siapa |
|---|---|---|
| Sudah lunas | [Refund tunai](#refund-tunai-per-item) untuk item itu (uang dikembalikan dari laci) | MANAGER |
| Belum dibayar | [Hapus item](#hapus-item-dari-order-yang-belum-dibayar) (`void-items`), lalu catat pembayaran dengan total baru | MANAGER, CASHIER |
| Semua item tidak bisa dibuat | Batalkan order (`cancel`), atau refund tunai semua item bila sudah lunas | Sesuai aturan cancel / MANAGER |

Order tetap muncul di daftar sampai itemnya di-void atau ordernya dibatalkan. Event `cashier:order-refunded` dan `cashier:order-updated` membawa field `needsAttention` yang menunjukkan apakah order itu masih punya item yang perlu ditindaklanjuti.

### Hapus item dari order yang belum dibayar

`POST /api/v1/outlets/:outletId/orders/:orderId/void-items`, body `{ "reason": "Kopi habis", "itemIds": ["…"] }`. Kasir ke atas, karena tidak ada uang yang keluar.

```
1. Lock order. Order CANCELLED/COMPLETED → 409 order_not_editable;
   sudah punya pembayaran PAID → 409 order_already_paid (pakai refund tunai)
2. Item tidak ada → 404 order_item_not_found; sudah dihapus → 409 item_already_voided
3. Semua item yang tersisa ikut dihapus → 409 order_would_be_empty (pakai cancel)
4. Item diberi voidedAt (tanpa CashRefund), lalu subtotal, diskon, pajak, service charge,
   dan total order dihitung ulang dari item yang tersisa (snapshot tarif order)
5. Item tiket dapur yang belum selesai ikut CANCELLED
6. Checkout online yang masih PENDING ditutup (nominalnya sudah tidak sama) dan
   dibatalkan di gateway setelah commit
7. Audit order.void-items; setelah commit: kitchen:ticket ke dapur, cashier:order-updated ke kasir
```

Respons: detail order (200) dengan total baru. Contoh: Kopi 20.000 + Teh 10.000 + pajak 10% = 33.000; Kopi dihapus → subtotal 10.000, pajak 1.000, total **11.000**.

**Pembayaran ditolak selama masih ada item tidak tersedia.** `POST .../payments` untuk order yang punya item `unavailableAt` terisi dan `voidedAt` kosong ditolak `409 order_needs_attention`, supaya pelanggan tidak membayar menu yang tidak bisa dibuat. Hapus itemnya dulu, lalu catat pembayaran.

## Error yang sering muncul

| Kode | Status | Kapan |
|---|---|---|
| `invalid_order_items` | 400 | Item order tidak valid (lihat [Validasi item](#validasi-item)) |
| `invalid_reference` | 400 | `tableId` POS tidak aktif / milik outlet lain |
| `insufficient_cash` | 400 | `cashReceived` kurang dari total |
| `forbidden` | 403 | Kasir membatalkan order `IN_PREPARATION`, atau role tidak cukup |
| `plan_feature_unavailable` | 403 | Endpoint dapur tanpa fitur `kds` |
| `order_item_not_found` | 404 | `itemIds` refund tunai bukan item order ini |
| `invalid_status_transition` | 409 | Transisi status order / item dapur tidak diizinkan |
| `conflict` | 409 | Status order diubah request lain |
| `order_unpaid` | 409 | `COMPLETED` sebelum lunas |
| `order_paid` | 409 | Cancel order yang sudah dibayar |
| `order_already_paid` | 409 | Tambah item / diskon / hapus item pada order yang sudah lunas |
| `order_not_editable` | 409 | Tambah item / diskon / hapus item pada order `CANCELLED`/`COMPLETED` |
| `discount_exceeds_subtotal` | 400 | Diskon nominal melebihi subtotal |
| `shift_not_open` | 409 | Bayar tunai / refund tunai tanpa shift kasir yang buka |
| `order_not_payable` | 409 | Bayar order `COMPLETED`/`CANCELLED` |
| `order_already_paid` | 409 | Order sudah punya payment `PAID` |
| `payment_not_refundable` | 409 | Payment bukan `PAID`, atau payment gateway |
| `order_partially_refunded` | 409 | Refund penuh setelah ada refund tunai |
| `order_not_refundable` | 409 | Refund tunai untuk order belum lunas / sudah batal |
| `item_already_voided` | 409 | Item sudah pernah direfund tunai |

Daftar lengkap ada di [11 · Kode Error](11-kode-error.md).
