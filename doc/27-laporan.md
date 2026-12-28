# 27 · Laporan

## Gambaran besar

Laporan dibagi dua: **laporan dasar** (semua paket) dan **laporan lanjutan** (hanya paket dengan fitur `advancedReports`, yaitu Pro). Semuanya hanya membaca data, tidak ada endpoint yang mengubah apa pun.

Aturan yang berlaku di semua laporan:

- **Penjualan = pembayaran berstatus `PAID`**, dihitung pada **tanggal lunasnya** (`Payment.paidAt`), bukan tanggal order dibuat.
- **Tanggal dibaca menurut zona waktu outlet** (`Outlet.timezone`). Pembayaran lunas 00.30 WIB tanggal 4 (17.30 UTC tanggal 3) masuk ke tanggal 4.
- Semua nominal di response berupa **string rupiah**, sama seperti endpoint lain (`"20000"`).

Kode ada di `src/modules/report`. Folder Postman: **24. Laporan Outlet**.

## Endpoint

| Method | Path | Siapa | Paket | Catatan |
|---|---|---|---|---|
| GET | `/outlets/:outletId/reports/summary` | Owner/admin business, `MANAGER` outlet | Semua | Ringkasan penjualan + per metode bayar |
| GET | `/outlets/:outletId/reports/daily` | Owner/admin business, `MANAGER` outlet | Semua | Penjualan per hari (untuk grafik) |
| GET | `/outlets/:outletId/reports/top-products` | Owner/admin business, `MANAGER` outlet | Semua | Produk terlaris, `limit` 1–50 (default 10) |
| GET | `/outlets/:outletId/reports/hourly` | Owner/admin business, `MANAGER` outlet | Pro | Jam ramai (24 baris) |
| GET | `/outlets/:outletId/reports/categories` | Owner/admin business, `MANAGER` outlet | Pro | Penjualan per kategori |
| GET | `/outlets/:outletId/reports/orders.csv` | Owner/admin business, `MANAGER` outlet | Pro | Ekspor CSV |
| GET | `/businesses/:businessId/reports/outlets` | Owner/admin business | Pro | Perbandingan antar outlet |

Semua path di bawah `/api/v1`.

### Akses

| Siapa | Laporan outlet | Perbandingan antar outlet |
|---|---|---|
| `OWNER` / `ADMIN` business | Boleh | Boleh |
| `MANAGER` outlet | Boleh | `404` (bukan anggota business) |
| `CASHIER` / `KITCHEN_STAFF` outlet | `403 forbidden` | `404` |
| Bukan anggota | `404 not_found` | `404 not_found` |
| Paket tanpa `advancedReports` | Laporan dasar boleh, laporan lanjutan `403 plan_feature_unavailable` | `403 plan_feature_unavailable` |

Lihat [21 · Multi-tenant](21-multi-tenant.md) untuk middleware tenant dan [22 · Paket & Langganan](22-paket-langganan.md) untuk fitur per paket.

## Rentang tanggal

Semua endpoint menerima query `from` dan `to` (opsional).

| Aturan | Detail |
|---|---|
| Format | `YYYY-MM-DD`, tanggal kalender outlet. Format lain → `400 validation_failed` |
| Inklusif | `from=2026-12-01&to=2026-12-31` = 1 Desember 00.00 sampai 31 Desember 24.00 waktu outlet |
| Keduanya kosong | Hari ini menurut zona waktu outlet |
| Hanya `from` | Dari `from` sampai hari ini |
| Hanya `to` | Satu hari, tanggal `to` saja |
| `from` > `to` | `400 validation_failed`, `fields.from` |
| Lebih dari 366 hari | `400 validation_failed`, `fields.to` (`MAX_RANGE_DAYS`) |

Setiap response laporan outlet membawa rentang yang dipakai:

```json
"range": { "from": "2026-12-01", "to": "2026-12-31", "timezone": "Asia/Jakarta" }
```

## Laporan dasar

### Ringkasan

`GET /outlets/:outletId/reports/summary?from=2026-12-04&to=2026-12-04`

```json
{
  "success": true,
  "data": {
    "range": { "from": "2026-12-04", "to": "2026-12-04", "timezone": "Asia/Jakarta" },
    "sales": {
      "orderCount": 3,
      "subtotal": "100000",
      "discount": "0",
      "tax": "0",
      "serviceCharge": "0",
      "total": "100000",
      "averageOrder": "33333",
      "netTotal": "100000"
    },
    "refunds": { "count": 1, "amount": "10000" },
    "cashRefunds": { "count": 0, "amount": "0" },
    "cancelledOrders": 1,
    "paymentMethods": [
      { "method": "CASH", "channel": "CASHIER", "orderCount": 1, "amount": "40000" },
      { "method": "QRIS", "channel": "CASHIER", "orderCount": 1, "amount": "40000" },
      { "method": "QRIS", "channel": "ONLINE", "orderCount": 1, "amount": "20000" }
    ]
  }
}
```

| Field | Arti |
|---|---|
| `sales.orderCount` | Jumlah pembayaran `PAID` di rentang. Satu order paling banyak punya satu pembayaran `PAID`, jadi sama dengan jumlah order lunas |
| `sales.subtotal`, `discount`, `tax`, `serviceCharge` | Jumlah kolom order (`subtotal`, `discountAmount`, `taxAmount`, `serviceChargeAmount`) dari order yang lunas |
| `sales.total` | Jumlah `Payment.amount` yang `PAID` |
| `sales.averageOrder` | `total / orderCount`, dibulatkan ke rupiah. `0` kalau belum ada penjualan |
| `sales.netTotal` | `total` dikurangi `cashRefunds.amount` (uang tunai yang keluar dari laci) |
| `refunds` | Pembayaran yang lunas di rentang ini lalu di-refund seluruhnya (dari kasir atau dashboard gateway). Statusnya `REFUNDED`, jadi **tidak** ikut dihitung di `sales` |
| `cashRefunds` | Refund tunai sebagian/seluruh item setelah lunas (mis. menu habis), dari tabel `CashRefund`, dihitung pada tanggal refund-nya |
| `cancelledOrders` | Order `CANCELLED` yang dibuat di rentang ini dan **tidak** punya pembayaran `PAID`/`REFUNDED` (batal sebelum lunas). Order yang batal karena refund sudah tercatat di `refunds` |
| `paymentMethods[].channel` | `ONLINE` = lewat payment gateway (`Payment.provider` terisi), `CASHIER` = dicatat kasir |

`paymentMethods` diurutkan dari nominal terbesar. Satu metode bisa muncul dua kali (mis. `QRIS` di kasir dan `QRIS` online). Lihat [24 · Order, Kasir & Dapur](24-order-kasir-dapur.md) untuk refund tunai dan [25 · Pembayaran & Gateway](25-pembayaran-gateway.md) untuk refund pembayaran.

### Penjualan per hari

`GET /outlets/:outletId/reports/daily?from=2026-12-02&to=2026-12-04`

```json
{
  "range": { "from": "2026-12-02", "to": "2026-12-04", "timezone": "Asia/Jakarta" },
  "days": [
    { "date": "2026-12-02", "orderCount": 0, "sales": "0" },
    { "date": "2026-12-03", "orderCount": 0, "sales": "0" },
    { "date": "2026-12-04", "orderCount": 1, "sales": "20000" }
  ]
}
```

Setiap tanggal di rentang selalu muncul, termasuk yang tanpa penjualan (diisi `0` di service). Frontend bisa langsung memakainya untuk grafik.

### Produk terlaris

`GET /outlets/:outletId/reports/top-products?from=2026-12-01&to=2026-12-31&limit=5`

```json
{
  "range": { "from": "2026-12-01", "to": "2026-12-31", "timezone": "Asia/Jakarta" },
  "products": [
    { "productId": "…", "name": "Kopi Susu", "quantity": 42, "sales": "840000" }
  ]
}
```

- Item dari order yang pembayarannya `PAID` di rentang. Pembayaran yang di-refund dan order batal tidak dihitung.
- Item yang sudah di-void (refund tunai, `voidedAt` terisi) **tidak** dihitung.
- Dikelompokkan per produk, semua varian digabung. `name` diambil dari snapshot nama item terbaru.
- Produk yang sudah dihapus (`productId` null) tetap muncul, dikelompokkan per nama snapshot-nya.
- `sales` = subtotal item (harga × jumlah, termasuk modifier), **sebelum** diskon/pajak order.
- Urutan: `quantity` terbanyak, lalu `sales`, lalu nama.

## Laporan lanjutan (Pro)

Dijaga `requireFeature("advancedReports")`. Paket tanpa fitur ini mendapat:

```json
{ "error": { "code": "plan_feature_unavailable", "message": "This feature is not available on your plan", "fields": { "feature": ["advancedReports"] } } }
```

### Jam ramai

`GET /outlets/:outletId/reports/hourly`

Selalu 24 baris, jam `0`–`23` **waktu outlet**, termasuk jam tanpa penjualan.

```json
{
  "range": { "from": "2026-12-01", "to": "2026-12-31", "timezone": "Asia/Jakarta" },
  "hours": [
    { "hour": 0, "orderCount": 0, "sales": "0" },
    { "hour": 10, "orderCount": 2, "sales": "60000" }
  ]
}
```

(Contoh di atas dipotong; response asli berisi 24 baris.)

### Per kategori

`GET /outlets/:outletId/reports/categories`

```json
{
  "categories": [
    { "categoryId": "…", "name": "Minuman", "quantity": 30, "sales": "600000" },
    { "categoryId": null, "name": "Tanpa kategori", "quantity": 2, "sales": "30000" }
  ]
}
```

- Kategori = kategori produk **saat ini**. `OrderItem` tidak menyimpan snapshot kategori, jadi kalau produk dipindah kategori, penjualan lamanya ikut pindah.
- Produk tanpa kategori, atau produk yang sudah dihapus, masuk `categoryId: null` dengan nama `"Tanpa kategori"`.
- Item yang di-void tidak dihitung. `sales` = subtotal item, sama seperti produk terlaris.
- Urutan: `sales` terbesar, lalu nama (`Tanpa kategori` di akhir kalau seri).

### Ekspor CSV

`GET /outlets/:outletId/reports/orders.csv?from=2026-12-01&to=2026-12-31`

Response berupa file, bukan JSON:

| | Nilai |
|---|---|
| `Content-Type` | `text/csv; charset=utf-8` |
| Nama file | `penjualan-<from>-sd-<to>.csv`, mis. `penjualan-2026-12-01-sd-2026-12-31.csv` |
| Encoding | UTF-8 dengan **BOM** di awal, supaya Excel membaca huruf dengan benar |
| Pemisah | Koma, baris diakhiri `\r\n` |
| Isi | Pembayaran `PAID` **dan** yang kemudian di-refund (`REFUNDED`), urut waktu lunas |

Kolom:

| Kolom | Isi |
|---|---|
| `Waktu Lunas` | `YYYY-MM-DD HH:MM` waktu outlet |
| `No. Order` | `orderNumber` |
| `Tipe` | `orderType` (mis. `TAKEAWAY`) |
| `Sumber` | `source` (mis. `POS`) |
| `Metode` | Metode bayar (mis. `CASH`) |
| `Kanal` | `Kasir` atau `Online` |
| `Status` | `Lunas` atau `Refund` |
| `Subtotal`, `Diskon`, `Pajak`, `Service Charge` | Dari order |
| `Total` | `Payment.amount` |
| `Refund Tunai` | `Order.refundedAmount` |

Contoh:

```
Waktu Lunas,No. Order,Tipe,Sumber,Metode,Kanal,Status,Subtotal,Diskon,Pajak,Service Charge,Total,Refund Tunai
2026-12-03 10:15,…,TAKEAWAY,POS,CASH,Kasir,Lunas,20000,0,0,0,20000,0
```

Aturan sel (`csvCell`):

- Sel yang mengandung koma, tanda kutip, atau baris baru dibungkus tanda kutip; tanda kutip di dalamnya digandakan (`Kata "enak"` → `"Kata ""enak"""`).
- Teks yang diawali `=`, `+`, `-`, `@`, tab, atau CR diberi awalan `'` (`=HYPERLINK(1)` → `'=HYPERLINK(1)`). Ini mencegah **CSV injection**: Excel tidak menjalankannya sebagai rumus. Angka tidak diubah.

### Mutasi stok

`GET /outlets/:outletId/reports/stock` dan `/stock.csv`. Dijelaskan di [37 · Stok Barang Jadi](37-stok.md#laporan-mutasi-stok-pro).

### Perbandingan antar outlet

`GET /businesses/:businessId/reports/outlets?from=2026-12-03&to=2026-12-03`

Hanya owner/admin business. Manager outlet bukan anggota business, jadi mendapat `404`.

```json
{
  "range": { "from": "2026-12-03", "to": "2026-12-03" },
  "outlets": [
    {
      "outletId": "…",
      "name": "Pusat",
      "code": "PST",
      "timezone": "Asia/Jakarta",
      "active": true,
      "orderCount": 2,
      "sales": "60000",
      "averageOrder": "30000",
      "refunds": { "count": 0, "amount": "0" }
    }
  ]
}
```

- `from`/`to` dibaca menurut **zona waktu masing-masing outlet**. Tanggal 3 untuk outlet WITA berakhir satu jam lebih awal (dalam UTC) dibanding outlet WIB.
- Business tidak punya zona waktu sendiri, jadi default "hari ini" (saat `from`/`to` kosong) memakai **WIB** (`BUSINESS_DEFAULT_TIMEZONE = "Asia/Jakarta"`). Karena itu `range` di sini tidak punya `timezone`.
- Semua outlet business muncul, termasuk outlet tanpa penjualan (nilai `0`) dan outlet nonaktif (`active: false`).
- Urutan: `sales` terbesar, lalu nama.

## Di balik layar

### Kenapa SQL mentah?

Laporan perlu `GROUP BY` tanggal/jam **menurut zona waktu outlet**. `groupBy` Prisma tidak bisa melakukan itu, jadi `report.repository.ts` memakai `prisma.$queryRaw`. Nilai dari user tetap dikirim sebagai parameter (`Prisma.sql`), bukan digabung ke string.

Kolom `DateTime` disimpan sebagai `TIMESTAMP` (UTC) tanpa zona waktu. Untuk mendapatkan jam lokal outlet:

```sql
(p."paidAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Jakarta'
```

### Kenapa batas rentang dihitung ke UTC dulu?

Filter rentang tidak mengubah kolomnya. Yang diubah adalah **batasnya**: 00.00 tanggal `from` dan 00.00 sehari setelah `to` (waktu outlet) dikonversi ke UTC, lalu kolom dibandingkan langsung:

```sql
p."paidAt" >= (('2026-12-01'::date)::timestamp AT TIME ZONE tz) AT TIME ZONE 'UTC'
AND p."paidAt" < (('2026-12-31'::date + 1)::timestamp AT TIME ZONE tz) AT TIME ZONE 'UTC'
```

Bentuk ini tetap bisa memakai index pada kolomnya (`Payment @@index([outletId, status, paidAt])`). `tz` bisa berupa parameter (laporan satu outlet) atau kolom `ot."timezone"` (perbandingan antar outlet, setiap outlet memakai zonanya sendiri).

Tanggal/jam yang tidak ada datanya tidak dikembalikan SQL. Service yang mengisinya dengan `0` (`daily`: setiap tanggal di rentang, `hourly`: 24 jam).

## Lihat juga

- [10 · Referensi API](10-referensi-api.md), [11 · Kode Error](11-kode-error.md)
- [28 · Panel Super Admin](28-panel-super-admin.md): angka bulanan untuk seluruh platform
