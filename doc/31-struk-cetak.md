# 31 · Struk & Slip Dapur

## Gambaran besar

Backend **tidak mencetak**. Server tidak bisa menjangkau printer di toko, jadi backend hanya menyusun *data* struk, dan aplikasi kasir yang mencetaknya.

Setiap respons berisi dua bentuk data yang sama:

| Bentuk | Dipakai untuk |
|---|---|
| Data terstruktur (`items`, `totals`, `payment`, …) | Menyusun tampilan struk sendiri, misalnya HTML + CSS untuk cetak browser |
| `text`: teks polos lebar tetap (32 karakter untuk kertas 58 mm, 48 untuk 80 mm) | Ditampilkan di `<pre>` lalu `window.print()`, atau dikirim langsung ke printer thermal Bluetooth/LAN (ESC/POS) |

Kode ada di `src/modules/receipt/`. Pembentuk teksnya ada di `receipt.text.ts`.

## Endpoint

| Method | Path | Peran | Keterangan |
|---|---|---|---|
| `GET` | `/outlets/:outletId/receipt-setting` | Staf outlet | Pengaturan struk. Belum pernah diatur → default |
| `PUT` | `/outlets/:outletId/receipt-setting` | MANAGER | Ganti seluruh pengaturan |
| `POST` | `/outlets/:outletId/receipt-setting/preview` | MANAGER | Pratinjau dari isi form, tanpa menyimpan |
| `POST` | `/outlets/:outletId/orders/:orderId/receipt` | MANAGER, CASHIER | Struk (order lunas) atau tagihan (belum dibayar) |
| `GET` | `/outlets/:outletId/orders/:orderId/kitchen-slip` | Staf outlet | Slip dapur tanpa harga |

OWNER/ADMIN business selalu lolos, sama seperti endpoint outlet lain.

## Pengaturan struk

```json
PUT /api/v1/outlets/:outletId/receipt-setting
{
  "header": "Buka 08.00-22.00",
  "footer": "Terima kasih!\nWiFi: senja123",
  "paperWidth": 58,
  "taxId": "01.234.567.8-901.000"
}

200 → { "header": "…", "footer": "…", "paperWidth": 58, "taxId": "…", "charsPerLine": 32 }
```

| Field | Aturan |
|---|---|
| `header`, `footer` | Opsional, maksimal 300 karakter, boleh beberapa baris (`\n`). Dicetak rata tengah |
| `paperWidth` | `58` (default) atau `80`. Nilai lain → `400 validation_failed` |
| `taxId` | NPWP atau nomor pajak, opsional, maksimal 40 karakter. Dicetak sebagai `NPWP …` |

PUT **mengganti seluruh pengaturan**: field yang tidak dikirim kembali ke default, dan teks kosong menjadi `null`. Setiap perubahan dicatat di audit log (`outlet.receipt-setting`).

Nama business, nama outlet, alamat, dan telepon diambil dari data outlet (`PATCH /outlets/:outletId`), bukan dari pengaturan ini. Logo belum didukung karena belum ada fitur upload gambar.

### Pratinjau pengaturan

`POST /api/v1/outlets/:outletId/receipt-setting/preview`. Body dan validasinya sama dengan `PUT /receipt-setting`, tetapi **tidak ada yang disimpan** dan tidak dicatat di audit log.

```json
200 → { "paperWidth": 58, "charsPerLine": 32, "text": "           Kopi Senja\n…" }
```

- Isinya order contoh (`CONTOH-0001`, 2 item, tunai). Nama, alamat, telepon, pajak, dan service charge memakai data outlet yang sebenarnya.
- Disusun oleh kode yang sama dengan struk asli, jadi tata letaknya sama dengan hasil cetak.
- Kirim **semua** isi form, bukan hanya field yang berubah. Field yang tidak dikirim dianggap default, sama seperti saat disimpan.
- Di frontend: panggil saat form dibuka dan setelah pengguna berhenti mengetik (debounce ±500 ms), lalu tampilkan `text` di `<pre>` dengan font monospace.

## Struk & tagihan

`POST /api/v1/outlets/:outletId/orders/:orderId/receipt`. Endpoint ini memakai POST karena setiap cetak struk lunas ikut dihitung.

| Kondisi order | `type` | Dihitung? |
|---|---|---|
| Punya pembayaran `PAID` | `RECEIPT` | Ya. `receiptPrintCount` +1, hasilnya dikirim sebagai `printNumber` |
| Belum dibayar (status apa pun selain `CANCELLED`) | `BILL` (tagihan, untuk pelanggan dine-in yang minta bon) | Tidak, `printNumber` = `null` |
| `CANCELLED` tanpa pembayaran | `409 order_not_printable` | – |

**Cetak ulang.** Cetakan ke-2 dan seterusnya bernilai `isCopy: true`, teksnya bertanda `SALINAN (cetakan ke-N)`, dan dicatat di audit log (`order.receipt-reprint`). Struk yang dicetak berkali-kali jadi mudah ditelusuri, misalnya bila ada penyalahgunaan bon.

Contoh respons (dipotong):

```json
{
  "type": "RECEIPT",
  "printNumber": 1,
  "isCopy": false,
  "paperWidth": 58,
  "charsPerLine": 32,
  "outlet": { "businessName": "Kopi Senja", "name": "Pusat", "address": "Jl. Mawar No. 1", "phone": "0812345678", "taxId": null, "timezone": "Asia/Jakarta" },
  "order": { "orderNumber": "ORD-261207-0001", "orderType": "DINE_IN", "tableName": "Meja 1", "customerName": "Andi", "…": "…" },
  "cashierName": "Budi",
  "items": [
    { "name": "Kopi", "quantity": 2, "unitPrice": "25000", "subtotal": "50000", "modifiers": ["Extra shot"], "notes": "Es sedikit" }
  ],
  "totals": {
    "subtotal": "60000", "discountAmount": "0",
    "serviceCharge": { "mode": "ADDED", "name": "Service", "rate": "5", "amount": "3000" },
    "tax": { "mode": "ADDED", "name": "PB1", "rate": "10", "amount": "6300" },
    "total": "69300", "refundedAmount": "0", "netTotal": "69300"
  },
  "payment": { "method": "CASH", "methodLabel": "Tunai", "amount": "69300", "cashReceived": "100000", "changeAmount": "30700", "paidAt": "…" },
  "refundedItems": [],
  "text": "           Kopi Senja\n…"
}
```

Isi `text` untuk kertas 58 mm:

```
           Kopi Senja
             Pusat
        Jl. Mawar No. 1
        Telp 0812345678
--------------------------------
No   : ORD-261207-0001
Waktu: 07/12/2026 16:18
Kasir: Budi
Tipe : Makan di tempat
Meja : Meja 1
Nama : Andi
--------------------------------
Kopi
  2 x 25.000              50.000
  + Extra shot
  * Es sedikit
Teh
  1 x 10.000              10.000
--------------------------------
Subtotal                  60.000
Service 5%                 3.000
PB1 10%                    6.300
TOTAL                     69.300
--------------------------------
Tunai                    100.000
Kembali                   30.700
--------------------------------
    Dicetak 07/12/2026 16:18
```

Aturan isi struk:

- **Waktu** memakai zona waktu outlet: waktu bayar untuk struk, waktu order untuk tagihan.
- **Kasir**: yang mencatat pembayaran. Untuk tagihan, atau order QR yang dibayar online, dipakai pembuat order bila ada.
- **Harga item** sudah termasuk modifier. Modifier ditulis `+ nama`, catatan item ditulis `* catatan`.
- **Diskon** tampil sebagai `Diskon 10%` (persen) atau `Diskon` (nominal), di bawah Subtotal. Data terstruktur: `totals.discount` = `{ type, rate, reason }` atau `null`.
- **Pajak/service `ADDED`** tampil di atas TOTAL. **`INCLUDED`** tampil di bawah TOTAL sebagai `Termasuk PB1 10%`, karena sudah ada di dalam harga.
- **Pembayaran tunai** menampilkan uang diterima dan kembalian. Metode lain menampilkan label metode dan nominalnya.
- **Item yang dihapus sebelum bayar** (`void-items`) tidak dicetak, karena tidak pernah ditagih.
- **Item yang direfund tunai setelah lunas** tetap tampil di daftar item (memang sudah dibayar), lalu muncul lagi di bagian `REFUND TUNAI` beserta nominal refund dan `TOTAL BERSIH`.

## Slip dapur

`GET /api/v1/outlets/:outletId/orders/:orderId/kitchen-slip`. Isinya daftar item **tanpa harga** untuk dicetak di kasir. Slip ini berguna sebagai cadangan saat layar dapur mati atau internet putus, dan untuk outlet tanpa layar dapur (paket Free).

```
           SLIP DAPUR
        ORD-261207-0001
--------------------------------
Waktu: 07/12/2026 16:18
Tipe : Makan di tempat
Meja : Meja 1
Nama : Andi
--------------------------------
2x Kopi
   + Extra shot
   * Es sedikit
--------------------------------
    Dicetak 07/12/2026 16:18
```

- Hanya memuat item yang masih harus dibuat: item yang sudah dihapus atau ditandai dapur tidak tersedia tidak ikut.
- Catatan order (`notes`) dicetak di bawah daftar item.
- Order `PENDING_PAYMENT` (order QR yang belum dibayar, belum boleh dimasak) dan `CANCELLED` → `409 order_not_printable` dengan `fields.status`.
- Slip dapur tidak dihitung dan tidak dicatat di audit log.

## Mencetak di aplikasi kasir

| Perangkat | Cara | Catatan |
|---|---|---|
| Laptop/PC/tablet dengan printer terpasang di sistem | Tampilkan `text` di `<pre>` dengan font monospace (atau susun HTML dari data terstruktur), CSS `@page { size: 58mm auto; margin: 0 }`, lalu `window.print()` | Dialog cetak muncul setiap kali. Bisa dilewati dengan Chrome `--kiosk-printing` |
| HP/tablet Android + printer thermal Bluetooth | Kirim `text` sebagai byte ESC/POS (Web Bluetooth di Chrome Android, atau aplikasi native/Capacitor). Tambahkan perintah potong kertas di akhir | iPhone/iPad tidak mendukung Web Bluetooth |
| Printer jaringan (LAN/WiFi) | Kirim `text` ke port 9100 lewat aplikasi perantara di perangkat toko | Browser tidak bisa membuka koneksi TCP langsung |

Tips:

- Ambil `charsPerLine` dari `GET /receipt-setting` (atau dari respons struk). Jangan menebak lebar kertas di aplikasi.
- Teks hanya berisi karakter ASCII biasa, jadi aman untuk code page default printer thermal.
- Panggil `POST .../receipt` **sekali per cetak fisik**. Untuk pratinjau di layar, simpan respons terakhir. Jangan memanggil ulang, karena setiap panggilan untuk order lunas menambah hitungan salinan.

## Database

| Tabel / kolom | Isi |
|---|---|
| `OutletReceiptSetting` | Satu baris per outlet (`outletId` = primary key): `header`, `footer`, `paperWidth`, `taxId`. Ikut terhapus bila outlet dihapus |
| `Order.receiptPrintCount` | Berapa kali struk lunas dicetak. Dinaikkan secara atomik (`increment`), jadi klik dobel tetap terhitung benar |

Migrasi: `20261207091449_receipt`.
