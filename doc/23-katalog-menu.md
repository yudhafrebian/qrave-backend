# 23 · Katalog & Menu

## Gambaran besar

Katalog punya **dua level**:

| Level | Isi | Dikelola oleh | Prefix endpoint |
|---|---|---|---|
| **Business** (master) | Kategori, produk, varian, modifier group & opsi | OWNER / ADMIN business | `/api/v1/businesses/:businessId/...` |
| **Outlet** | Harga & status aktif produk/varian di outlet itu, tanda habis hari ini | MANAGER ke atas (harga), MANAGER/CASHIER/KITCHEN_STAFF (tanda habis) | `/api/v1/outlets/:outletId/...` |

Aturan utamanya: **produk master belum bisa dijual sebelum diberi harga aktif di outlet.** Satu produk bisa dijual di outlet A dengan harga 20.000 dan tidak dijual sama sekali di outlet B.

Menu yang dilihat kasir (POS) dan pelanggan (QR meja) dibangun dari fungsi yang sama, `getOutletMenu()` di `catalog.service.ts`. Validasi item saat order dibuat memakai aturan yang sama. Lihat [24 · Order, Kasir & Dapur](24-order-kasir-dapur.md).

Kode: `src/modules/catalog`, `src/modules/table`, `src/lib/sold-out.ts`. Postman: folder **7–11** dan **26. Menu Habis & Refund Tunai**.

## Katalog master (level business)

Semua endpoint di bawah memakai `requireAuth` + `loadBusinessContext` + `requireBusinessRole("OWNER", "ADMIN")`. Staf outlet (MANAGER/CASHIER/KITCHEN_STAFF) tidak bisa mengubah katalog master. Setiap perubahan dicatat ke audit log (`category.create`, `product.update`, `variant.create`, `modifier-group.update`, dan seterusnya).

| Method | Path | Catatan |
|---|---|---|
| `GET` | `/businesses/:businessId/categories` | Semua kategori |
| `POST` | `/businesses/:businessId/categories` | `{ name, description?, sortOrder? }` → 201 |
| `PATCH` | `/businesses/:businessId/categories/:categoryId` | `name`, `description`, `sortOrder`, `active` (minimal satu field) |
| `GET` | `/businesses/:businessId/products` | Paginated. Query: `search`, `categoryId`, `active=true\|false` |
| `POST` | `/businesses/:businessId/products` | `{ name, description?, sku?, imageUrl?, categoryId? }` → 201 |
| `GET` | `/businesses/:businessId/products/:productId` | Detail + kategori, varian, modifier group terpasang |
| `PATCH` | `/businesses/:businessId/products/:productId` | `name`, `description`, `sku`, `imageUrl`, `categoryId`, `active` |
| `PUT` | `/businesses/:businessId/products/:productId/modifier-groups` | `{ modifierGroupIds: [...] }`, menggantikan seluruh daftar |
| `POST` | `/businesses/:businessId/products/:productId/variants` | `{ name, sku?, sortOrder? }` → 201 |
| `PATCH` | `/businesses/:businessId/products/:productId/variants/:variantId` | `name`, `sku`, `sortOrder`, `active` |
| `GET` | `/businesses/:businessId/modifier-groups` | Semua group + opsinya |
| `POST` | `/businesses/:businessId/modifier-groups` | `{ name, minSelection?, maxSelection? }` → 201 |
| `PATCH` | `/businesses/:businessId/modifier-groups/:groupId` | `name`, `minSelection`, `maxSelection`, `active` |
| `POST` | `/businesses/:businessId/modifier-groups/:groupId/options` | `{ name, priceAdjustment?, sortOrder? }` → 201 |
| `PATCH` | `/businesses/:businessId/modifier-groups/:groupId/options/:optionId` | `name`, `priceAdjustment`, `sortOrder`, `active` |

Tidak ada endpoint hapus. Data dimatikan dengan `active: false`, supaya order lama tetap merujuk ke data yang ada.

### Aturan data

| Aturan | Akibat kalau dilanggar |
|---|---|
| Nama kategori unik per business | `409 conflict` |
| SKU produk unik per business (SKU kosong boleh lebih dari satu). SKU otomatis di-trim dan di-uppercase | `409 conflict` |
| Nama varian unik per produk | `409 conflict` |
| `categoryId` harus milik business yang sama | `400 invalid_reference`, `fields.categoryId` berisi id yang tidak ditemukan |
| `modifierGroupIds` harus milik business yang sama, tanpa duplikat, maksimal 20 | `400 invalid_reference` / `400 validation_failed` |
| Produk/varian/group/opsi milik business lain | `404 not_found` (sama seperti id yang tidak ada) |
| `minSelection` ≤ `maxSelection` (dicek juga saat update, gabungan nilai lama + baru) | `400 validation_failed` |
| `priceAdjustment` dan harga: angka ≥ 0, maksimal 2 desimal | `400 validation_failed` |

### Varian

- Varian dipakai untuk ukuran atau pilihan yang **mengganti harga**, misalnya Latte Regular dan Latte Large.
- Harga varian **absolut**, bukan selisih. Kalau produk punya varian aktif, harga produk tidak dipakai, dan pelanggan **wajib** memilih satu varian.

### Modifier group & opsi

- Modifier dipakai untuk tambahan yang **menambah harga** di atas harga dasar, misalnya "Gula" (Normal/Less) atau "Topping" (Extra shot +5.000).
- `minSelection` (0–50, default 0) dan `maxSelection` (1–50, default 1) menentukan berapa opsi yang boleh dipilih dari group itu per item.
- `required` **tidak dikirim client**. Server mengisinya otomatis: `required = minSelection > 0`.
- `priceAdjustment` opsi berlaku sama di **semua outlet**.
- Satu group bisa dipasang ke banyak produk. Urutan `modifierGroupIds` di `PUT .../modifier-groups` = urutan tampil di menu. Kirim `[]` untuk melepas semua group.

```json
POST /api/v1/businesses/:businessId/modifier-groups
{ "name": "Gula", "minSelection": 1, "maxSelection": 1 }

201 → { "success": true, "data": { "id": "...", "name": "Gula", "minSelection": 1, "maxSelection": 1, "required": true, "active": true, "options": [] } }
```

## Harga & aktivasi per outlet

Harga disimpan di dua tabel:

| Tabel | Kunci unik | Kolom penting |
|---|---|---|
| `OutletProduct` | `outletId` + `productId` | `price`, `active`, `soldOutDate` |
| `OutletProductVariant` | `outletId` + `variantId` | `price` (absolut, menggantikan harga produk), `active`, `soldOutDate` |

| Method | Path | Siapa | Catatan |
|---|---|---|---|
| `GET` | `/outlets/:outletId/products` | MANAGER ke atas | Semua produk aktif business + harga di outlet ini (bisa kosong, artinya belum diberi harga) |
| `PUT` | `/outlets/:outletId/products/:productId/price` | MANAGER ke atas | `{ price, active? }`, upsert. `active` default `true` |
| `PUT` | `/outlets/:outletId/variants/:variantId/price` | MANAGER ke atas | `{ price, active? }`, upsert |

"MANAGER ke atas" artinya MANAGER outlet, atau OWNER/ADMIN business pemilik outlet. Produk/varian dari business lain → `404`. Setiap perubahan dicatat ke audit (`outlet-product.set-price`, `outlet-variant.set-price`).

### Kapan produk tampil di menu (dan bisa dipesan)

Sebuah produk tampil di menu outlet hanya kalau **semua** syarat ini terpenuhi:

1. Produk `active = true`.
2. Produk tanpa kategori, atau kategorinya `active = true`.
3. Ada `OutletProduct` untuk outlet itu dengan `active = true`.
4. Kalau produk punya varian aktif: minimal satu varian aktif yang punya `OutletProductVariant` aktif di outlet itu. Varian tanpa harga aktif tidak tampil.

Akibat syarat 3, **produk bervarian tetap perlu `OutletProduct` aktif**, walaupun harganya tidak dipakai. Test memakai harga `0` untuk ini:

```
PUT /outlets/:outletId/products/:latteId/price    { "price": 0 }
PUT /outlets/:outletId/variants/:regularId/price  { "price": 25000 }
```

Modifier group yang ikut ke menu hanya group aktif yang punya minimal satu opsi aktif. Group tanpa opsi aktif dilewati.

## Menu outlet

`GET /api/v1/outlets/:outletId/menu`. Semua staf outlet (termasuk KITCHEN_STAFF) dan OWNER/ADMIN business.

Menu dikelompokkan per kategori aktif (urut `sortOrder`, lalu nama). Kategori tanpa produk yang bisa dijual tidak ikut. Produk tanpa kategori dikumpulkan di section terakhir dengan `id: null` dan nama `"Lainnya"`.

```json
{
  "success": true,
  "data": {
    "categories": [
      {
        "id": "...", "name": "Kopi", "description": null,
        "products": [
          {
            "id": "...", "name": "Latte", "description": null, "imageUrl": null, "categoryId": "...",
            "price": null,
            "soldOut": false,
            "variants": [
              { "id": "...", "name": "Regular", "price": "25000", "soldOut": false },
              { "id": "...", "name": "Large", "price": "30000", "soldOut": true }
            ],
            "modifierGroups": [
              { "id": "...", "name": "Gula", "minSelection": 1, "maxSelection": 1, "required": true,
                "options": [{ "id": "...", "name": "Normal", "priceAdjustment": "0" }] }
            ]
          }
        ]
      }
    ]
  }
}
```

| Field | Arti |
|---|---|
| `price` | Harga produk di outlet. `null` kalau produk punya varian (harga ada di setiap varian) |
| `variants` | Varian yang bisa dijual. `[]` untuk produk tanpa varian |
| `soldOut` (produk) | `true` kalau produk ditandai habis hari ini, **atau** semua variannya habis |
| `variants[].soldOut` | `true` kalau varian ditandai habis hari ini, **atau** produknya ditandai habis |

Nominal uang dikirim sebagai **string** (`"25000"`), karena kolomnya `Decimal`.

Produk yang habis **tetap tampil** di menu, tapi tidak bisa dipesan.

## Meja & QR

Setiap meja (`RestaurantTable`) punya `qrToken` acak yang dicetak menjadi QR. Pelanggan yang scan QR membuka halaman frontend `/t/:qrToken`, yang memanggil endpoint publik.

| Method | Path | Siapa | Catatan |
|---|---|---|---|
| `GET` | `/outlets/:outletId/tables` | Semua staf outlet | Kasir memilih meja saat order dine-in |
| `POST` | `/outlets/:outletId/tables` | MANAGER ke atas | `{ name, capacity? }` (`capacity` 1–100, default 2) → 201 |
| `PATCH` | `/outlets/:outletId/tables/:tableId` | MANAGER ke atas | `name`, `capacity`, `active` |
| `POST` | `/outlets/:outletId/tables/:tableId/rotate-qr` | MANAGER ke atas | Token baru → 200. QR lama **langsung** tidak berlaku |
| `GET` | `/public/tables/:qrToken` | Publik (tanpa login) | Info business, outlet, meja, dan menu. Rate limit 120 request/menit per IP |

- Nama meja unik per outlet (`409 conflict`). Meja outlet lain → `404`.
- `qrToken` = 16 byte acak dalam `base64url` (22 karakter), sehingga tidak bisa ditebak.
- Respons meja untuk staf berisi `qrUrl` = `${WEB_ORIGIN}/t/${qrToken}`. Lihat [02 · Konfigurasi](02-konfigurasi.md).
- `qrToken` tidak ikut disimpan di audit log.

### Kapan dipakai rotate QR

Kalau QR lama bocor, misalnya difoto pelanggan lalu dipakai dari luar restoran. Setelah rotate, QR yang tercetak harus diganti.

### Menu QR publik

`GET /api/v1/public/tables/:qrToken`:

```json
{
  "success": true,
  "data": {
    "business": { "name": "Kopi Senja" },
    "outlet": { "id": "...", "name": "Pusat", "address": null, "phone": null, "timezone": "Asia/Jakarta" },
    "table": { "id": "...", "name": "Meja 1" },
    "menu": { "categories": [ ... ] }
  }
}
```

Isi `menu` sama persis dengan `GET /outlets/:outletId/menu`.

Fungsi `resolvePublicTable()` di `table.service.ts` menjawab **404** kalau salah satu kondisi ini terjadi:

| Kondisi | Respons |
|---|---|
| Format token salah (bukan `[A-Za-z0-9_-]{16,64}`) | 404 |
| Token tidak ditemukan (termasuk token lama setelah rotate) | 404 |
| Meja nonaktif | 404 |
| Outlet nonaktif | 404 |
| Business nonaktif | 404 |
| Paket business tidak punya fitur `qrOrdering` | 404 |

Fungsi yang sama dipakai oleh order QR dan pembayaran online publik, jadi aturan 404 ini juga berlaku di sana.

### Kenapa semua alasan dijawab 404 yang sama?

Endpoint ini publik. Kalau responsnya berbeda untuk "meja nonaktif" dan "token tidak ada", orang luar bisa menebak token mana yang pernah valid atau mengetahui status business. Komentar di kode: *"Sengaja tidak membedakan alasannya supaya tidak membocorkan info ke publik."* Paket dijelaskan di [22 · Paket & Langganan](22-paket-langganan.md).

## Tanda habis (sold out)

Staf bisa menandai produk atau satu varian **habis untuk hari ini**. Besoknya otomatis tersedia lagi tanpa perlu dinyalakan manual.

| Method | Path | Siapa | Body |
|---|---|---|---|
| `PUT` | `/outlets/:outletId/products/:productId/sold-out` | MANAGER, CASHIER, KITCHEN_STAFF (+ OWNER/ADMIN) | `{ "soldOut": true \| false }` |
| `PUT` | `/outlets/:outletId/variants/:variantId/sold-out` | MANAGER, CASHIER, KITCHEN_STAFF (+ OWNER/ADMIN) | `{ "soldOut": true \| false }` |

```json
PUT /api/v1/outlets/:outletId/products/:productId/sold-out
{ "soldOut": true }

200 → { "success": true, "data": { "productId": "...", "variantId": null, "soldOut": true, "soldOutDate": "2026-12-04T00:00:00.000Z" } }
```

- Produk/varian yang belum punya harga di outlet ini (`OutletProduct` / `OutletProductVariant` belum ada) → `404`.
- `soldOut` bukan boolean → `400`.
- Dicatat ke audit: `outlet-product.sold-out` / `outlet-product.available`, `outlet-variant.sold-out` / `outlet-variant.available`.
- Setelah commit, server mengirim event realtime `menu:sold-out` ke layar kasir. Payload-nya sama dengan `data` di atas. Lihat [29 · Realtime](29-realtime.md).

### Cara kerja: `soldOutDate`

Yang disimpan bukan boolean, tapi **tanggal bisnis outlet** (`soldOutDate`, kolom `@db.Date`) di `OutletProduct` atau `OutletProductVariant`.

```
Tandai habis    → soldOutDate = tanggal hari ini di timezone outlet (mis. 2026-12-04)
Tandai tersedia → soldOutDate = null
Cek habis       → soldOutDate == tanggal bisnis hari ini?
```

Fungsi di `src/lib/sold-out.ts`:

| Fungsi | Isi |
|---|---|
| `soldOutDateToday(timezone)` | `businessDate(timezone)` sebagai tengah malam UTC |
| `isSoldOutToday(soldOutDate, timezone)` | `true` hanya kalau tanggalnya sama dengan tanggal bisnis hari ini |

Tanggal bisnis memakai `timezone` outlet (default `Asia/Jakarta`), lewat `businessDate()` di `src/lib/counter.ts`. Begitu tanggal di timezone outlet berganti, `isSoldOutToday` menjadi `false` dengan sendirinya. Tidak ada job yang mereset kolom ini.

### Produk vs varian

| Yang ditandai | Efek di menu | Efek saat order |
|---|---|---|
| Produk | Produk dan **semua** variannya `soldOut: true` | Item produk itu ditolak `sold_out` di `items.N.productId` |
| Satu varian (mis. Latte L) | Hanya varian itu `soldOut: true`. Produk tetap `soldOut: false` selama masih ada varian lain yang tersedia | Hanya varian itu ditolak `sold_out` di `items.N.variantId`. Varian lain tetap bisa dipesan |
| Semua varian satu per satu | Produk ikut tampil `soldOut: true` | Setiap varian ditolak `sold_out` |

Penolakan berlaku untuk order POS dan order QR. Format errornya dijelaskan di [24 · Order, Kasir & Dapur](24-order-kasir-dapur.md#validasi-item).

### Ditandai otomatis oleh dapur

Saat dapur menandai item "tidak tersedia" (`POST .../kitchen/tickets/:ticketId/items/:itemId/unavailable`), produk item itu otomatis ditandai habis hari ini. Kalau item itu bervarian, **hanya variannya** yang ditandai habis. Event `menu:sold-out` ikut dikirim. Detailnya di [24 · Order, Kasir & Dapur](24-order-kasir-dapur.md#item-tidak-tersedia-di-dapur).
