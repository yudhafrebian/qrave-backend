# 37 · Stok Barang Jadi

Stok satuan untuk barang yang dijual apa adanya (teh botol, kue, kerupuk), terpisah per outlet. Tersedia di semua paket; peringatan stok menipis dan laporan khusus Pro (fitur `advancedReports`). Bahan baku dan resep **tidak** termasuk.

Kode: `src/modules/stock`. Postman: folder **32. Stok Barang Jadi**.

## Dasar

- Pelacakan **mati** secara default. Produk yang tidak dilacak tetap memakai [tanda habis](23-katalog-menu.md#tanda-habis-sold-out) saja.
- Produk bervarian dilacak **per varian**.
- Angka stok = jumlah yang **masih bisa dijual**. Barang di order yang belum dibayar sudah dikurangi.
- Stok 0 = habis (`soldOut: true`) sampai diisi lagi. Berbeda dengan tanda habis manual, stok 0 tidak reset besoknya, dan tombol "tersedia lagi" tidak mengubahnya.

## Kapan stok berubah

| Kejadian | Stok | Riwayat |
|---|---|---|
| Order dibuat (POS / QR), item ditambah | Berkurang | `SALE` |
| Order dibatalkan, item belum lunas dihapus, order QR batal otomatis | Kembali | `RETURN` |
| Refund kasir (penuh atau tunai per item) dengan `returnStock: true` | Kembali | `RETURN` |
| Refund kasir tanpa `returnStock` | Tetap (dianggap terbuang) | – |
| Refund dari dashboard payment gateway | Tetap. Barang masih bagus → catat `RESTOCK` | – |
| Dapur menandai "tidak tersedia" | Tetap, juga saat itemnya dihapus. Betulkan dengan `CORRECTION` | – |

Stok dipotong saat order **dibuat**, bukan saat dibayar, supaya pelanggan tidak membayar barang yang sudah habis.

**Rebutan sisa terakhir:** baris stok dikunci (`SELECT ... FOR UPDATE`) di dalam transaksi order, jadi order kedua menunggu lalu ditolak. CHECK di database menjaga stok tidak pernah minus.

**Tidak kembali dobel:** `OrderItem.stockHeld` menyimpan jumlah yang dipotong dan dinolkan saat dikembalikan.

## Order QR yang ditinggal

Order QR yang tidak dibayar akan menahan stok, jadi dibatalkan otomatis setelah `UNPAID_ORDER_EXPIRY_MINUTES` (default 30) menit tanpa aktivitas. Dicek tiap 5 menit, jadi pembatalan terjadi sekitar menit ke-30 sampai 35.

- Hanya order `PENDING_PAYMENT` dari QR yang **menahan stok**. Order tanpa barang berstok tidak disentuh.
- Checkout online yang masih berlaku → ditunda.
- Checkout yang sudah habis → status ditanyakan ke gateway dulu. Ternyata lunas → order masuk dapur. Gateway tidak menjawab → ditunda ke putaran berikutnya.
- Pembayaran yang tetap masuk setelah order batal → [antrean perlu refund](25-pembayaran-gateway.md).
- Audit: `order.auto-cancel` (aktor `SYSTEM`). Kasir menerima `cashier:order-updated`.

## Endpoint

Semua di bawah `/api/v1/outlets/:outletId`. OWNER/ADMIN business punya akses MANAGER.

### `GET /stock` (semua staf)

Satu baris per produk tanpa varian, atau per varian. `?tracked=true` = hanya yang dilacak.

```json
{ "productName": "Teh Botol", "variantName": null, "sku": null, "productId": "...", "variantId": null, "trackStock": true, "stockQty": 24, "soldOut": false, "lowStockThreshold": 5, "lowStock": false }
```

`stockQty: null` = tidak dilacak. `?low=true` (Pro) = hanya yang menipis atau habis. Di paket lain `lowStockThreshold` selalu `null`, `lowStock` selalu `false`, dan `?low=true` dijawab `403`.

### `PUT /stock/tracking` (MANAGER)

```json
{ "productId": "...", "variantId": "...", "trackStock": true, "quantity": 24 }
```

`variantId` hanya untuk produk bervarian. `quantity` wajib saat menyalakan dan tidak boleh ada saat mematikan. Audit: `stock.track` / `stock.untrack`.

### `PUT /stock/threshold` (MANAGER, Pro)

```json
{ "productId": "...", "lowStockThreshold": 5 }
```

Stok disebut **menipis** bila sisa ≤ batas. `null` menghapus batas. Saat sisa turun melewati batas, layar kasir menerima [`stock:low`](29-realtime.md). Tidak ada email. Turun paket → batas tetap tersimpan, peringatan berhenti. Audit: `stock.set-threshold`.

### `POST /stock/movements` (MANAGER)

```json
{ "type": "RESTOCK", "productId": "...", "quantity": 24, "reason": "Kiriman supplier" }
```

| `type` | Arti `quantity` | `reason` |
|---|---|---|
| `RESTOCK` | Ditambahkan (min 1) | Opsional |
| `WASTE` | Dikurangkan (min 1, maksimal sisa stok) | Wajib |
| `CORRECTION` | Sisa stok yang baru (min 0), **bukan selisih** | Wajib |

Kirim `Idempotency-Key` supaya kirim ulang tidak menambah dua kali. Audit: `stock.restock`, `stock.waste`, `stock.correction`.

### `GET /stock/movements` (MANAGER)

Terbaru dulu, dengan `page`/`pageSize`. Filter: `productId`, `variantId`, `type`, `from`, `to` (ISO 8601 dengan zona waktu, rentang `createdAt`; `from` inklusif, `to` eksklusif).

### Laporan mutasi stok (Pro)

`GET /reports/stock?from=2026-12-01&to=2026-12-31` (MANAGER). Rentang tanggal sama seperti [laporan lain](27-laporan.md#rentang-tanggal): zona waktu outlet, inklusif, kosong = hari ini. `GET /reports/stock.csv` untuk versi CSV.

```json
{ "productId": "...", "variantId": null, "productName": "Teh Botol", "variantName": null, "sku": null,
  "opening": 10, "restock": 24, "sold": 18, "returned": 2, "waste": 1, "correction": -1, "closing": 16 }
```

`opening + restock − sold + returned − waste + correction = closing`

- Yang tampil: barang yang dilacak, atau yang stoknya berubah di rentang itu.
- `sold` = dipotong oleh **order**, dihitung pada tanggal order dibuat, termasuk yang belum lunas. Karena itu angkanya bisa berbeda dari produk terlaris, yang memakai tanggal lunas.
- Stok awal saat pelacakan dinyalakan masuk ke `correction`.

Kode error ada di [11 · Kode Error](11-kode-error.md).

## Untuk frontend

- **POS:** tampilkan `stock` dari `GET /outlets/:outletId/menu`, dan batasi jumlah di keranjang.
- **Halaman QR:** sisa stok tidak dikirim ke publik. Tangani `insufficient_stock:<sisa>` di `fields`, misalnya "Sisa 2".
- **Stok menipis (Pro):** dengarkan `stock:low` di layar kasir, dan pakai `?low=true` untuk daftar belanja.
- **Refund:** tampilkan pilihan "Kembalikan ke stok" dan kirim `returnStock`. Default: tidak dicentang.
- **Realtime:** `menu:sold-out` dikirim saat stok menjadi 0 dan saat terisi lagi. Perubahan jumlah lainnya tidak dikirim, jadi muat ulang menu untuk angka terbaru.
- **Order QR:** beri tahu pelanggan bahwa order batal bila tidak dibayar dalam 30 menit, dan tangani status `CANCELLED`.
