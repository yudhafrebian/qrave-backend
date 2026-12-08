# 32 · Shift Kasir

## Gambaran besar

Satu outlet punya **satu laci kas** dan paling banyak **satu shift buka** pada satu waktu. Shift mencatat semua uang yang masuk dan keluar dari laci. Saat shift ditutup, kasir menghitung uang fisik, lalu sistem membandingkannya dengan perhitungan sistem.

```
Buka shift (modal awal)
   ├─ bayar tunai            → kas masuk
   ├─ kas masuk / kas keluar → mis. tambah uang kecil, beli es batu
   ├─ refund tunai per item  → kas keluar
   └─ refund penuh tunai     → kas keluar
Tutup shift (hitung uang) → selisih = hitung − sistem
```

Kode ada di `src/modules/shift/`. Berlaku untuk semua paket.

## Aturan utama

| Aksi | Butuh shift buka? | Dicatat ke shift |
|---|---|---|
| Catat pembayaran **tunai** | **Wajib**. Tanpa shift → `409 shift_not_open` | `Payment.shiftId` |
| Catat pembayaran non-tunai di kasir (QRIS statis, EDC, transfer, …) | Tidak | `Payment.shiftId` bila ada shift buka (untuk rekap penjualan shift) |
| Refund tunai per item (`cash-refunds`) | **Wajib** | `CashRefund.shiftId` |
| Refund penuh pembayaran **tunai** | **Wajib** | `Payment.refundShiftId`: shift saat refund, bukan shift saat bayar |
| Refund penuh pembayaran non-tunai | Tidak | – |
| Pembayaran online (gateway) | Tidak | Tidak dicatat ke shift |

Refund penuh dicatat di shift **saat refund terjadi**, karena uangnya keluar dari laci shift itu. Contoh: pembayaran tunai di shift pagi lalu direfund di shift sore akan mengurangi kas shift sore.

## Endpoint

| Method | Path | Peran | Keterangan |
|---|---|---|---|
| `GET` | `/outlets/:outletId/shifts/current` | MANAGER, CASHIER | Shift yang sedang buka (`null` bila tidak ada) |
| `POST` | `/outlets/:outletId/shifts` | MANAGER, CASHIER | Buka shift `{ openingCash, notes? }` → 201 |
| `POST` | `/outlets/:outletId/shifts/current/movements` | MANAGER, CASHIER | Kas masuk/keluar `{ type, amount, reason }` → 201 |
| `POST` | `/outlets/:outletId/shifts/current/close` | MANAGER, CASHIER | Tutup shift `{ countedCash, notes? }` |
| `GET` | `/outlets/:outletId/shifts` | MANAGER | Riwayat shift (paginated). Query: `status`, `from`, `to` (ISO 8601, rentang `openedAt`) |
| `GET` | `/outlets/:outletId/shifts/:shiftId` | MANAGER | Detail + rekap shift |

OWNER/ADMIN business selalu lolos. Staf dapur mendapat 403.

## Kas yang diharapkan sistem

```
expectedCash = openingCash
             + cashSales            (pembayaran tunai yang dicatat di shift ini)
             + cashIn               (kas masuk)
             − cashOut              (kas keluar)
             − cashRefunds          (refund tunai per item di shift ini)
             − cashPaymentRefunds   (refund penuh pembayaran tunai di shift ini)

difference   = countedCash − expectedCash   (minus = uang kurang, plus = uang lebih)
```

`cashSales` memakai **nominal pembayaran** (`amount` = total order), bukan uang yang diterima. Kembalian sudah keluar lagi dari laci, jadi `cashReceived − changeAmount = amount`.

Contoh rekap (`GET /shifts/current` sebagai MANAGER):

```json
{
  "id": "…",
  "status": "OPEN",
  "openingCash": "100000",
  "blind": false,
  "sales": {
    "count": 4,
    "total": "70000",
    "byMethod": [
      { "method": "CASH", "count": 3, "amount": "60000" },
      { "method": "QRIS", "count": 1, "amount": "10000" }
    ]
  },
  "cash": {
    "openingCash": "100000",
    "cashSales": "60000",
    "cashIn": "50000",
    "cashOut": "15000",
    "cashPaymentRefunds": "10000",
    "cashRefunds": "10000",
    "expectedCash": "175000"
  },
  "refunds": { "cashRefundCount": 1, "paymentRefundCount": 1 },
  "movements": [
    { "type": "CASH_IN", "amount": "50000", "reason": "Tambah uang kecil", "createdBy": { "name": "Budi" }, "…": "…" },
    { "type": "CASH_OUT", "amount": "15000", "reason": "Beli es batu", "…": "…" }
  ],
  "countedCash": null,
  "difference": null
}
```

`sales` berisi pembayaran yang **dicatat** di shift ini, termasuk yang kemudian direfund. Refund-nya dihitung terpisah di shift tempat refund terjadi.

## Hitung buta (kasir)

Selama shift masih buka, **KASIR tidak melihat angka sistem**: `GET /shifts/current` mengembalikan `blind: true` dengan `sales`, `cash`, dan `refunds` bernilai `null`. Tujuannya supaya kasir menghitung uang apa adanya, bukan menyesuaikan dengan angka sistem.

MANAGER dan OWNER/ADMIN selalu melihat semuanya. Setelah shift ditutup, respons tutup shift menampilkan hasil lengkap (termasuk selisih) ke siapa pun yang menutup.

## Buka shift

```json
POST /outlets/:outletId/shifts
{ "openingCash": 200000, "notes": "Modal awal" }
```

- `openingCash` ≥ 0, maksimal 2 desimal.
- Sudah ada shift buka → `409 shift_already_open`. Dua kasir yang membuka bersamaan juga aman: partial unique index `CashShift_one_open_per_outlet` hanya mengizinkan satu.
- Audit: `shift.open`.

## Kas masuk / keluar

```json
POST /outlets/:outletId/shifts/current/movements
{ "type": "CASH_OUT", "amount": 15000, "reason": "Beli es batu" }
```

- `type`: `CASH_IN` (tambah uang kecil, setoran modal) atau `CASH_OUT` (belanja kecil, setor ke owner).
- `amount` > 0. `reason` 3–300 karakter, wajib supaya bisa diperiksa.
- `CASH_OUT` melebihi kas sistem saat itu → `409 insufficient_drawer_cash`.
- Audit: `shift.cash-in` / `shift.cash-out`.

## Tutup shift

```json
POST /outlets/:outletId/shifts/current/close
{ "countedCash": 170000, "notes": "Tutup malam" }

200 → { "status": "CLOSED", "countedCash": "170000", "difference": "-5000", "cash": { "expectedCash": "175000", … }, … }
```

- Sistem menghitung `expectedCash`, lalu menyimpan `expectedCash`, `countedCash`, dan `difference` di baris shift. Angkanya **dibekukan**: detail shift yang sudah tutup selalu memakai angka saat tutup.
- Setelah tutup, bayar/refund tunai ditolak `409 shift_not_open` sampai shift baru dibuka.
- Order yang belum dibayar tidak menghalangi tutup shift. Order bukan milik shift; yang dicatat shift hanya uangnya.
- Audit: `shift.close` (berisi sistem, hitung, dan selisih).

## Keamanan data saat paralel

Transaksi kas (bayar tunai, refund, kas masuk/keluar) mengunci shift yang buka dengan `SELECT … FOR SHARE`, sehingga bisa berjalan bersamaan. Tutup shift mengunci dengan `FOR UPDATE`:

- tutup shift menunggu transaksi kas yang sedang berjalan selesai, jadi transaksi itu ikut terhitung;
- transaksi kas yang datang selama tutup shift menunggu, lalu tidak menemukan shift buka dan ditolak `409 shift_not_open`.

Jadi tidak ada uang yang tercatat di shift setelah hitungannya dibekukan.

## Alur di aplikasi kasir

1. Saat aplikasi kasir dibuka, panggil `GET /shifts/current`. `null` → tampilkan layar "Buka shift" (input modal awal).
2. Bila bayar tunai mendapat `409 shift_not_open` (misalnya shift baru ditutup di perangkat lain), arahkan ke layar buka shift.
3. Saat tutup: minta kasir menghitung uang per pecahan, jumlahkan di aplikasi, lalu kirim `countedCash`. Tampilkan selisih dari respons.

## Database

| Tabel / kolom | Isi |
|---|---|
| `CashShift` | `status` (`OPEN`/`CLOSED`), `openingCash`, `expectedCash`/`countedCash`/`difference` (diisi saat tutup), `openedById`/`closedById`, catatan buka/tutup |
| `CashMovement` | Kas masuk/keluar: `type`, `amount`, `reason`, `createdById` |
| `Payment.shiftId`, `Payment.refundShiftId` | Shift saat dicatat / saat refund penuh tunai |
| `CashRefund.shiftId` | Shift saat refund tunai per item |

Constraint manual di migrasi `cash_shift_discount`: partial unique `CashShift_one_open_per_outlet`, `CHECK openingCash >= 0`, dan `CHECK amount > 0` pada `CashMovement`.
