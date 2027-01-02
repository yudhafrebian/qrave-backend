# 36 · Panduan Frontend: Langkah dari Awal sampai Akhir

Urutan pekerjaan frontend Qrave, dari menyiapkan proyek sampai rilis. Tiap fase berisi tujuan, langkah dengan endpoint yang dipakai, hal yang wajib diperhatikan, dan kapan fase dianggap selesai.

Dokumen ini adalah **peta kerja**. Tipe body dan respons setiap endpoint (TypeScript, siap disalin) ada di [10 · Referensi API](10-referensi-api.md#bentuk-body--respons). Aturan bisnis dan error tetap ada di dokumen domain yang ditautkan. Klien API, login, dan halaman akun dijelaskan lengkap di [17 · Integrasi Frontend](17-integrasi-frontend.md); di sini hanya dirangkum.

Semua path endpoint di bawah relatif terhadap `/api/v1`.

## Gambaran aplikasi

Frontend Qrave terdiri dari lima bagian. Semuanya **harus dilayani dari satu origin**, yaitu `WEB_ORIGIN` (mis. `https://app.domainkamu.com`), karena CORS backend hanya mengizinkan satu origin.

| Bagian | Path frontend (saran) | Pengguna | Perangkat |
|---|---|---|---|
| Halaman akun | `/login`, `/register`, `/verify-email`, `/forgot-password`, `/reset-password`, `/set-password`, `/akun` | Semua user | Semua |
| Dashboard pemilik | `/b/:businessId/...` | OWNER, ADMIN business, MANAGER outlet | Laptop / tablet |
| Kasir (POS) | `/pos/:outletId` | MANAGER, CASHIER | Tablet / PC kasir |
| Layar dapur (KDS) | `/kds/:outletId` | KITCHEN_STAFF, MANAGER | Tablet / TV dapur |
| Menu QR pelanggan | `/t/:qrToken` | Pelanggan, tanpa login | HP pelanggan |
| Panel super admin | `/admin/...` | SUPER_ADMIN | Laptop |

Path yang **tidak boleh diganti** tanpa mengubah backend, karena tertulis di email dan QR: `/login`, `/verify-email`, `/forgot-password`, `/reset-password`, `/set-password`, `/t/:qrToken` (lihat [17 · Peta halaman](17-integrasi-frontend.md#peta-halaman-frontend-yang-dibutuhkan)).

## Urutan fase

| Fase | Isi | Butuh fase |
|---|---|---|
| 0 | Persiapan proyek & lingkungan | – |
| 1 | Fondasi: klien API, sesi, error, format, routing | 0 |
| 2 | Halaman akun | 1 |
| 3 | Onboarding & pemilihan business / outlet | 2 |
| 4 | Dashboard pemilik: outlet, staf, katalog, meja, pengaturan | 3 |
| 5 | Menu QR pelanggan | 4 (butuh menu & meja) |
| 6 | Kasir (POS) | 4 |
| 7 | Layar dapur (KDS) | 6 |
| 8 | Langganan & invoice | 3 |
| 9 | Saldo, rekening & penarikan | 4 |
| 10 | Laporan | 6 (butuh data order) |
| 11 | Hapus akun, tutup usaha, business disuspend | 3 |
| 12 | Panel super admin | 2 |
| 13 | Uji menyeluruh & rilis | semua |

Fase 5–12 bisa dikerjakan paralel oleh orang berbeda setelah fase 4 selesai. Untuk peluncuran pertama, prioritas tertinggi adalah 0–8, karena itu yang dibutuhkan agar satu restoran bisa beroperasi dan membayar langganan.

---

## Fase 0 · Persiapan

1. **Jalankan backend lokal** sesuai [01 · Memulai](01-memulai.md): database, `.env`, `npm run db:seed` (paket + super admin), `npm run dev`. API di `http://localhost:4000`.
2. **Set `WEB_ORIGIN`** di `.env` backend ke alamat dev server frontend (default `http://localhost:3000`). Port lain → ubah nilainya, kalau tidak semua request ditolak CORS.
3. **Import koleksi Postman** `postman/qrave.postman_collection.json` untuk melihat contoh request dan respons nyata. Jalankan folder berurutan dari atas untuk mengisi data contoh (business, outlet, menu, meja, order).
4. **Siapkan akun uji**: super admin dari seed, satu owner, lalu staf (manager, kasir, dapur) yang dibuat dari dashboard di fase 4.
5. **Google login** (opsional di awal): tambahkan origin dev ke *Authorized JavaScript origins* di Google Cloud ([07](07-login-google.md)).
6. **Midtrans sandbox** untuk fase 5 dan 8: isi `MIDTRANS_SERVER_KEY` sandbox di backend ([25](25-pembayaran-gateway.md)). Tanpa itu, endpoint checkout menjawab `503 payment_gateway_unavailable` (bisa dipakai untuk menguji tampilan error).

**Selesai bila:** frontend dev server bisa memanggil `GET /api/health` dan `GET /plans` tanpa error CORS.

---

## Fase 1 · Fondasi

Semua layar bergantung pada fase ini. Kerjakan dengan teliti sekali saja.

### 1.1 Klien API

Ikuti [17 · Klien API dengan refresh otomatis](17-integrasi-frontend.md#klien-api-dengan-refresh-otomatis):

- `credentials: "include"` di setiap request (cookie `httpOnly`, token **tidak** disimpan di JavaScript).
- Header `X-Requested-With: XMLHttpRequest` di setiap request non-GET. Tanpa itu → `403 csrf_blocked`.
- `401` → panggil `POST /auth/refresh` **sekali** (satu promise bersama untuk semua request yang gagal bersamaan), ulangi request. Tetap `401` → ke `/login`.
- Error dibentuk jadi objek `{ status, code, fields }` dari `{ error: { code, message, fields } }`.
- Untuk upload foto (multipart), jangan set `Content-Type` manual; biarkan browser mengisinya dengan boundary.

### 1.2 Penanganan error global

Tentukan tampilan berdasarkan `code`, **bukan** `message` (lihat [11 · Kode Error](11-kode-error.md)):

| Kode | Tampilan global |
|---|---|
| `validation_failed` | Tampilkan `fields` di bawah input masing-masing |
| `not_found` (404) | "Data tidak ditemukan". Juga dipakai untuk data milik tenant lain |
| `forbidden` (403) | "Kamu tidak punya akses" |
| `plan_feature_unavailable`, `plan_limit_reached` | Ajakan upgrade, tautan ke halaman langganan |
| `business_suspended` | Halaman penuh "Usaha dinonaktifkan, hubungi dukungan" |
| `too_many_attempts` (429) | "Terlalu banyak percobaan, coba lagi nanti" |
| `internal_error`, kesalahan jaringan | "Terjadi kesalahan, coba lagi" + tombol ulangi |

### 1.3 Format data

- **Uang selalu string** (`"85470"`). Tampilkan dengan format rupiah (`Rp85.470`). Kalau perlu menghitung di frontend (mis. kembalian sebelum dikirim), pakai library desimal, bukan `Number`. Angka yang dikirim ke backend (mis. `cashReceived`, `amount` penarikan) adalah number.
- **Tanggal** dari API dalam ISO UTC. Tampilkan dalam **timezone outlet** (`outlet.timezone`) untuk data outlet (order, shift, laporan), dan WIB untuk data langganan/invoice.
- **Pagination**: query `page`, `pageSize` (maks 100). Respons `data` (array) + `meta { page, pageSize, total, totalPages }`.

### 1.4 Status sesi & routing

- Saat aplikasi dibuka: `GET /auth/me`. `200` = login, simpan profil. Gagal = belum login.
- Guard per bagian: halaman akun publik; dashboard/POS/KDS butuh login; `/admin` butuh `role === "SUPER_ADMIN"`; `/t/:qrToken` publik.
- Konteks aktif (business dan outlet terpilih) disimpan di state + URL (`/b/:businessId`, `/pos/:outletId`), bukan hanya di memori, supaya refresh halaman tidak hilang.

### 1.5 Idempotency-Key

Siapkan helper untuk aksi yang tidak boleh dobel (buat order, tambah item, bayar, refund tunai, order QR): buat UUID **sekali saat tombol ditekan**, simpan bersama aksi, dan pakai key yang sama untuk setiap percobaan ulang. Lihat [10 · Idempotency-Key](10-referensi-api.md#header-idempotency-key-aman-dikirim-ulang).

**Selesai bila:** login → reload halaman tetap login; access token kedaluwarsa (tunggu 15 menit atau hapus cookie `access_token`) → request tetap berhasil lewat refresh; error validasi tampil per field.

---

## Fase 2 · Halaman akun

Semua alur dijelaskan lengkap di [17](17-integrasi-frontend.md). Daftar pekerjaannya:

| Halaman | Endpoint | Catatan penting |
|---|---|---|
| Register | `POST /auth/register` | Selalu 202. Jangan pernah menampilkan "email sudah terdaftar" |
| `/verify-email?token=` | `POST /auth/verify-email` | Hapus token dari URL, `<meta name="referrer" content="no-referrer">` |
| Kirim ulang verifikasi | `POST /auth/resend-verification` | Tombol nonaktif 60 detik |
| Login | `POST /auth/login`, `POST /auth/google` | `email_not_verified` → tombol kirim ulang. `deletionCancelled: true` → info "penghapusan akun dibatalkan" |
| `/forgot-password` | `POST /auth/forgot-password` | Pesan selalu sama |
| `/reset-password?token=` | `POST /auth/reset-password` | Sama seperti verify: hapus token dari URL |
| `/set-password?token=` | `POST /auth/reset-password` | Untuk **staf baru** yang dibuatkan akun oleh manager. Endpoint sama dengan reset; judul halaman "Buat password". Link berlaku 7 hari ([21](21-multi-tenant.md#akun-staf-baru-buat-password-lewat-email)) |
| Profil `/akun` | `GET/PATCH /auth/me`, `POST /auth/change-password` | `hasPassword: false` (akun Google) → tombol "Buat password" lewat lupa password |
| Logout | `POST /auth/logout`, `POST /auth/logout-all` | Bersihkan semua state, putuskan socket realtime |

Aturan input yang sama dengan backend: nama 1–100 karakter, password 12 karakter s.d. 72 byte.

**Selesai bila:** semua alur di tabel berjalan dengan email sungguhan (atau SMTP dev), termasuk link kedaluwarsa dan link diklik dua kali.

---

## Fase 3 · Onboarding & pemilihan business / outlet

### 3.1 Setelah login

```
GET /businesses
 ├─ kosong                         → layar "Buat usaha pertama"
 ├─ satu business, role OWNER/ADMIN → langsung ke dashboard business itu
 ├─ role null (hanya staf outlet)  → pilih outlet → buka POS atau KDS sesuai role outlet
 └─ lebih dari satu                → layar pilih business
```

Setiap item berisi `role` business (`OWNER` / `ADMIN` / `null`), `suspended`, dan `outlets[]` (dengan `role` outlet untuk staf). Lihat [21 · Business](21-multi-tenant.md#business).

Arahkan berdasarkan role:

| Role | Halaman awal |
|---|---|
| OWNER / ADMIN business | Dashboard business |
| MANAGER outlet | Dashboard outlet (menu, harga, staf, meja, laporan, saldo) + tombol buka POS |
| CASHIER | POS outlet |
| KITCHEN_STAFF | KDS outlet |

`suspended: true` → tampilkan halaman "Usaha dinonaktifkan, hubungi dukungan" untuk business itu (fase 11).

### 3.2 Buat usaha pertama

1. Form `POST /businesses` dengan `name` (wajib, 2–100), `legalName`, `phone`, `email`, `address` (opsional). Data ini juga dipakai di invoice langganan.
2. Business baru otomatis memakai paket **Free** dan owner menerima email sambutan.
3. Langsung lanjut ke wizard **buat outlet pertama**: `POST /businesses/:businessId/outlets` dengan `name`, `code` (huruf besar, angka, `-`, 2–20), `timezone` (default `Asia/Jakarta`).
4. Setelah itu arahkan ke checklist awal: tambah menu → atur harga outlet → buat meja → tambah staf.

Error yang perlu ditangani: `403 owner_business_suspended`, `403 plan_limit_reached` (kuota outlet), `409 conflict` (kode outlet sudah dipakai).

### 3.3 Paket & fitur (entitlement)

`GET /businesses/:businessId` mengembalikan `myRole` dan `entitlement`:

```json
{ "status": "ACTIVE", "currentPeriodEnd": "…", "graceEndsAt": null,
  "plan": { "code": "FREE", "name": "Free" },
  "limits": { "maxOutlets": 1, "maxUsers": 2 },
  "features": { "qrOrdering": true, "onlinePayment": false, "kds": false, "advancedReports": false } }
```

Simpan di state business dan pakai untuk:

- Menyembunyikan atau mengunci menu yang fiturnya tidak ada (ikon gembok + ajakan upgrade): KDS (`kds`), meja & QR untuk pelanggan (`qrOrdering`), bayar online di QR (`onlinePayment`), laporan lanjutan (`advancedReports`).
- Menonaktifkan tombol "Tambah outlet/staf" bila kuota penuh (`limits`, `null` = tanpa batas). Backend tetap memeriksa; frontend hanya memperjelas.
- Banner **masa tenggang**: `status === "PAST_DUE"` → "Paket berakhir, perpanjang sebelum {graceEndsAt}". Banner pengingat bila `currentPeriodEnd` tinggal ≤ 7 hari.

Muat ulang entitlement setelah pembayaran langganan berhasil (fase 8).

**Selesai bila:** user baru bisa register → login → buat usaha → buat outlet, dan staf yang login langsung masuk ke POS/KDS outletnya.

---

## Fase 4 · Dashboard pemilik

### 4.1 Business & outlet

| Layar | Endpoint | Akses |
|---|---|---|
| Profil usaha | `GET/PATCH /businesses/:businessId` | OWNER/ADMIN |
| Daftar & tambah outlet | `GET/POST /businesses/:businessId/outlets`. Daftar paginated (default 20) dengan `search`, `active`; untuk dropdown pemilih outlet kirim `pageSize=100` dan ambil halaman berikutnya selama `page < totalPages` | OWNER/ADMIN |
| Aktif/nonaktif outlet | `PATCH /businesses/:businessId/outlets/:outletId/status` | OWNER/ADMIN |
| Detail & ubah outlet | `GET/PATCH /outlets/:outletId` | lihat: staf outlet; ubah: OWNER/ADMIN |
| Pajak & service charge | `GET/PUT /outlets/:outletId/charge-setting` | ubah: MANAGER ke atas ([21](21-multi-tenant.md#detail-outlet--charge-setting)) |
| Pengaturan struk | `GET/PUT /outlets/:outletId/receipt-setting`, pratinjau: `POST .../receipt-setting/preview` | ubah: MANAGER ke atas ([31](31-struk-cetak.md)) |

### 4.2 Staf

| Layar | Endpoint | Catatan |
|---|---|---|
| Admin business | `GET/POST/DELETE /businesses/:businessId/members` | Hanya OWNER yang menambah/menghapus. User harus sudah terdaftar (`404 user_not_found` → minta orangnya register dulu) |
| Staf outlet | `GET/POST /outlets/:outletId/members`, `PATCH/DELETE .../members/:memberId` | Daftar paginated dengan `search`, `role`. Role `MANAGER`, `CASHIER`, `KITCHEN_STAFF`. Email belum terdaftar → akun dibuat dan link "buat password" dikirim otomatis |
| Kirim ulang link | `POST /outlets/:outletId/members/:memberId/resend-setup` | Cooldown 60 detik |

- Staf ber-role MANAGER hanya bisa dikelola OWNER/ADMIN. Sembunyikan opsi itu untuk MANAGER.
- Tangani `409 already_business_member`, `403 plan_limit_reached` (kuota user).

### 4.3 Katalog (level business)

Urutan form yang disarankan: kategori → modifier group & opsi → produk (+ varian, foto, pasang modifier). Lihat [23 · Katalog & Menu](23-katalog-menu.md).

| Layar | Endpoint |
|---|---|
| Kategori | `GET/POST /businesses/:businessId/categories`, `PATCH .../categories/:categoryId` |
| Modifier group & opsi | `GET/POST /businesses/:businessId/modifier-groups`, `PATCH .../:groupId`, `POST/PATCH .../:groupId/options[/:optionId]` |
| Produk | `GET/POST /businesses/:businessId/products`, `GET/PATCH .../products/:productId` |
| Varian | `POST .../products/:productId/variants`, `PATCH .../variants/:variantId` |
| Modifier di produk | `PUT .../products/:productId/modifier-groups` (ganti seluruh daftar) |
| Foto produk | `PUT .../products/:productId/image` (multipart, field `image`), `DELETE` sama |

**Foto produk** ([23 · Foto produk](23-katalog-menu.md#foto-produk)):

- Upload **terpisah** dari simpan produk: simpan produk dulu (dapat `id`), lalu upload foto.
- JPEG/PNG/WebP, maks 5 MB. Kompres di browser dulu bila lebih besar (mis. sisi terpanjang 2000 px).
- Respons berisi `image: { small, large }`. Pakai `small` (400 px) untuk daftar/grid, `large` (1200 px) untuk detail. `image: null` → tampilkan placeholder.
- Error: `413 payload_too_large`, `422 invalid_image`, `409 conflict` (foto diganti bersamaan di tab lain → muat ulang).

### 4.4 Harga & menu per outlet

Produk master belum tampil di outlet sebelum diaktifkan dan diberi harga di outlet itu ([23 · Harga & aktivasi per outlet](23-katalog-menu.md#harga--aktivasi-per-outlet)).

| Layar | Endpoint |
|---|---|
| Daftar produk + harga outlet | `GET /outlets/:outletId/products` (MANAGER ke atas) |
| Atur harga & aktif produk | `PUT /outlets/:outletId/products/:productId/price` |
| Atur harga & aktif varian | `PUT /outlets/:outletId/variants/:variantId/price` |
| Pratinjau menu outlet | `GET /outlets/:outletId/menu` |

Buat layar ini seperti tabel yang bisa diedit massal (satu baris per produk/varian, kolom harga + toggle aktif), karena owner akan mengatur puluhan produk sekaligus.

### 4.5 Meja & QR

| Layar | Endpoint |
|---|---|
| Daftar, tambah, ubah meja | `GET/POST /outlets/:outletId/tables`, `PATCH .../tables/:tableId` |
| Ganti QR (QR bocor) | `POST .../tables/:tableId/rotate-qr` |

- Respons meja berisi `qrUrl` (`WEB_ORIGIN/t/<qrToken>`). **Gambar QR dibuat di frontend** dari `qrUrl` (mis. library `qrcode`), tidak disimpan di backend. Membuat ulang gambar dari `qrUrl` yang sama selalu menghasilkan QR yang sama, jadi aman ditampilkan atau dicetak kapan saja.
- Sediakan **cetak QR**: satu meja atau semua meja sekaligus (halaman cetak berisi QR + nama meja + nama outlet, ukuran mis. 6×6 cm).
- Rotate QR wajib konfirmasi: "QR lama langsung tidak berlaku, QR yang tercetak harus diganti".
- Fitur `qrOrdering` tidak ada di paket → menu meja tetap boleh dipakai kasir (pilih meja saat dine-in), tapi beri tahu bahwa scan QR pelanggan butuh upgrade.

**Selesai bila:** owner bisa menyiapkan satu outlet dari nol sampai siap jualan (menu berharga, meja dengan QR tercetak, staf terundang) tanpa Postman.

---

## Fase 5 · Menu QR pelanggan (`/t/:qrToken`)

Halaman tanpa login, dibuka dari HP pelanggan. Utamakan cepat dan ringan (mobile-first, gambar `small`). Semua endpoint memakai rate limit 120 request/menit/IP.

### Alur

```
1. GET /public/tables/:qrToken              → business, outlet, meja, menu
   404 → "QR tidak valid atau tidak aktif, minta bantuan pelayan"
2. Pelanggan memilih item (varian, modifier sesuai aturan min/max, catatan) → keranjang di browser
3. POST /public/tables/:qrToken/orders      { customerName?, notes?, items }
   + Idempotency-Key                        → order status PENDING_PAYMENT
   Simpan orderId di localStorage per qrToken
4. Pilihan bayar:
   a. "Bayar di kasir"  → tampilkan nomor order, minta pelanggan ke kasir
   b. "Bayar online"    → POST .../orders/:orderId/pay (hanya bila onlinePayment: true di langkah 1)
        snapToken ada   → popup Midtrans Snap
        snapToken null  → redirect ke redirectUrl (DOKU)
5. Setelah popup ditutup / kembali dari halaman bayar:
   poll GET .../orders/:orderId/payment tiap 3 detik (maks ±2 menit)
   PAID → "Pembayaran berhasil, pesanan diteruskan ke dapur"
6. Status pesanan: GET .../orders/:orderId (poll tiap 10–15 detik selama halaman terbuka)
```

Detail: [23 · Menu QR publik](23-katalog-menu.md#menu-qr-publik), [24 · Membuat order](24-order-kasir-dapur.md#membuat-order), [25 · Pembayaran online order QR](25-pembayaran-gateway.md#pembayaran-online-order-qr).

### Hal penting

- **Simpan `orderId` di `localStorage`** (kunci per `qrToken`). Pelanggan yang menutup tab, kembali dari halaman bayar, atau membuka QR lagi harus melihat pesanannya yang masih berjalan, bukan keranjang kosong.
- **Kembali dari halaman bayar**: backend belum mengirim URL kembali ke gateway. Untuk Midtrans, isi *Finish Redirect URL* di dashboard Midtrans ke halaman frontend (mis. `WEB_ORIGIN/bayar-selesai`) yang membaca `orderId` dari `localStorage` lalu kembali ke `/t/:qrToken`. Untuk DOKU, pelanggan kembali manual; pastikan membuka QR lagi menampilkan status pesanannya.
- **Produk habis** (`soldOut: true`): tetap tampil, tombol pesan nonaktif. Order dengan item habis → `400 invalid_order_items`, `fields["items.N.productId"] = ["sold_out"]` → tandai item di keranjang.
- `409 order_already_paid` saat bayar online → pelanggan sudah bayar di kasir; tampilkan status terbaru.
- `POST` tetap wajib header `X-Requested-With`.
- Harga, pajak, dan total **selalu dari respons backend**. Total di keranjang hanya perkiraan.

**Selesai bila:** dari HP, scan QR → pesan → bayar dengan Midtrans sandbox → tiket muncul di dapur; dan alur "bayar di kasir" berjalan sampai kasir menerima pembayaran.

---

## Fase 6 · Kasir (POS) (`/pos/:outletId`)

Layar paling sering dipakai. Optimalkan untuk layar sentuh, sedikit klik, dan koneksi yang tidak stabil.

### 6.1 Saat POS dibuka

1. `GET /outlets/:outletId` (nama, timezone) dan `GET /outlets/:outletId/menu`.
2. `GET /outlets/:outletId/shifts/current`. `null` → modal **Buka shift** dengan modal awal: `POST /outlets/:outletId/shifts`. Kasir menghitung buta (`blind: true`): jangan tampilkan kas yang diharapkan sistem ([32](32-shift-kasir.md)).
3. Sambungkan Socket.IO dan `cashier:join` `{ outletId }` (lihat 6.6).
4. `GET /outlets/:outletId/orders?needsAttention=true` untuk badge "perlu tindakan".

### 6.2 Membuat order

```
Pilih tipe: DINE_IN (pilih meja dari GET /outlets/:outletId/tables) / TAKEAWAY
Pilih produk → varian → modifier → jumlah → catatan
POST /outlets/:outletId/orders + Idempotency-Key   → order PLACED, tiket dapur dibuat
```

- Body dan aturan validasi: [24 · Order POS](24-order-kasir-dapur.md#order-pos).
- Simpan Idempotency-Key bersama keranjang. Timeout / jaringan putus → kirim ulang dengan key sama. Header respons `Idempotent-Replayed: true` = order sudah tercatat sebelumnya.

### 6.3 Order berjalan (open bill)

| Aksi | Endpoint | Siapa |
|---|---|---|
| Daftar order aktif | `GET /outlets/:outletId/orders` (filter status) | Semua |
| Cari nomor order dari struk | `GET /outlets/:outletId/orders?search=0012` (boleh sebagian) | Semua |
| Detail | `GET .../orders/:orderId` | Semua |
| Tambah item | `POST .../orders/:orderId/items` + Idempotency-Key | MANAGER/CASHIER |
| Hapus item (belum dibayar) | `POST .../orders/:orderId/void-items` | MANAGER/CASHIER |
| Diskon / hapus diskon | `PUT/DELETE .../orders/:orderId/discount` | MANAGER |
| Ubah status (disajikan, selesai) | `PATCH .../orders/:orderId/status` | Semua |
| Batalkan | `POST .../orders/:orderId/cancel` | MANAGER/CASHIER (yang sedang dimasak hanya MANAGER) |
| Cetak tagihan | `POST .../orders/:orderId/receipt` (belum dibayar → tagihan) | MANAGER/CASHIER |
| Slip dapur | `GET .../orders/:orderId/kitchen-slip` | Semua |

Tampilkan `discountAmount` dan `total` dari respons, jangan dihitung sendiri. Order QR yang belum dibayar online juga muncul di sini (status `PENDING_PAYMENT`) dan bisa dibayar di kasir.

### 6.4 Pembayaran & struk

1. Layar bayar: total dari order, pilih metode `CASH`, `QRIS` (statis), `DEBIT_CARD`, `CREDIT_CARD`, `BANK_TRANSFER`, `OTHER`.
2. Tunai: input uang diterima + tombol cepat (uang pas, 50.000, 100.000). Tampilkan kembalian.
3. `POST .../orders/:orderId/payments` `{ method, cashReceived?, notes? }` + Idempotency-Key ([24 · Pembayaran manual](24-order-kasir-dapur.md#pembayaran-manual-oleh-kasir)).
4. Sukses → `POST .../orders/:orderId/receipt` lalu cetak `data.text` (monospace, `charsPerLine` karakter) ke printer thermal atau dialog cetak browser ([31](31-struk-cetak.md)). Panggil sekali per cetak fisik; cetakan kedua dan seterusnya otomatis bertanda salinan.

Error penting: `409 shift_not_open` (tunai tanpa shift → buka shift), `409 order_already_paid`, `409 order_not_payable`.

### 6.5 Refund & tindakan "perlu perhatian"

| Situasi | Aksi | Siapa |
|---|---|---|
| Dapur menandai item tidak tersedia, order belum dibayar | `void-items` lalu bayar dengan total baru | MANAGER/CASHIER |
| Item batal setelah order lunas | `POST .../orders/:orderId/cash-refunds` + Idempotency-Key | MANAGER |
| Batalkan seluruh pembayaran manual | `POST /outlets/:outletId/payments/:paymentId/refund` | MANAGER |

Detail: [24 · Order yang perlu ditindaklanjuti](24-order-kasir-dapur.md#order-yang-perlu-ditindaklanjuti). Untuk aksi khusus MANAGER, kasir bisa memanggil manager untuk login di perangkat yang sama atau mengerjakannya dari perangkat manager.

### 6.6 Realtime kasir

Event room `cashier:<outletId>` ([29](29-realtime.md)):

| Event | Tindakan di layar |
|---|---|
| `cashier:attention` | Bunyi + badge "perlu tindakan", muat ulang daftar `needsAttention` |
| `cashier:order-updated` | Perbarui order di daftar (status, item, `needsAttention`) |
| `cashier:order-refunded` | Perbarui order, tampilkan info refund |
| `menu:sold-out` | Tandai produk/varian habis di grid menu |
| `business:suspended` / `business:closed` | Tutup POS, tampilkan halaman informasi |

Setelah **tersambung ulang**, muat ulang data lewat REST (order aktif dan `needsAttention`), karena event selama terputus tidak dikirim ulang. Handshake gagal `unauthenticated` → `POST /auth/refresh`, lalu sambung lagi.

### 6.7 Tanda habis & shift

- Tandai habis hari ini / tersedia lagi: `PUT /outlets/:outletId/products/:productId/sold-out` dan `.../variants/:variantId/sold-out` (MANAGER/CASHIER/KITCHEN_STAFF). Otomatis kembali tersedia esok hari ([23](23-katalog-menu.md#tanda-habis-sold-out)).
- **Stok barang jadi** (halaman stok, input restock, pilihan "kembalikan ke stok" saat refund): lihat [37](37-stok.md#untuk-frontend).
- Kas masuk/keluar: `POST .../shifts/current/movements`.
- Tutup shift: kasir menghitung uang di laci, `POST .../shifts/current/close`. Hasil selisih ditampilkan setelah tutup. Riwayat & rekap shift untuk MANAGER: `GET .../shifts`, `GET .../shifts/:shiftId`.

**Selesai bila:** satu shift penuh bisa dijalankan tanpa Postman: buka shift → order dine-in & takeaway → tambah item → diskon (manager) → bayar tunai & non-tunai → cetak struk → refund tunai → tutup shift dengan selisih benar; dan memutus internet saat bayar lalu mengulang tidak membuat pembayaran dobel.

---

## Fase 7 · Layar dapur (KDS) (`/kds/:outletId`)

Butuh fitur paket `kds`. Paket tanpa fitur itu → `403 plan_feature_unavailable` (REST) atau ack `plan_feature_unavailable` (socket): tampilkan "Layar dapur tersedia di paket Basic/Pro".

1. `GET /outlets/:outletId/kitchen/tickets` untuk tiket aktif ([24 · Dapur](24-order-kasir-dapur.md#dapur-kds)).
2. Socket.IO `kitchen:join` `{ outletId }`; event `kitchen:ticket` → tambah/perbarui kartu tiket + bunyi untuk tiket baru.
3. Tampilan kartu per tiket: nomor order, meja/takeaway, waktu masuk (timer), item + modifier + catatan, status per item.
4. Aksi:
   - Mulai / siap semua item tiket: `PATCH .../kitchen/tickets/:ticketId` `{ status: "IN_PROGRESS" | "READY" }`.
   - Per item: `PATCH .../kitchen/tickets/:ticketId/items/:itemId`.
   - Bahan habis: `POST .../items/:itemId/unavailable` → produk/varian otomatis ditandai habis dan kasir mendapat `cashier:attention`.
5. Status hanya bisa maju. Status order ikut maju otomatis dari status tiket.
6. Setelah reconnect: muat ulang tiket lewat REST.

Desain untuk dibaca dari jauh: huruf besar, kontras tinggi, tombol besar, tanpa perlu scroll horizontal. Pertimbangkan mode layar penuh dan mencegah layar tidur (Wake Lock API).

**Selesai bila:** order dari POS dan QR muncul di KDS dalam ±1 detik tanpa refresh, dan menandai item tidak tersedia memunculkan peringatan di POS.

---

## Fase 8 · Langganan & invoice (`/b/:businessId/langganan`)

Detail: [22 · Paket & Langganan](22-paket-langganan.md).

### 8.1 Halaman harga & status paket

1. `GET /plans` (publik) untuk kartu paket: harga bulanan/tahunan, diskon tahunan (`amount - discountAmount`), batas, fitur. Juga bisa dipakai di landing page.
2. Status saat ini dari `entitlement` (fase 3.3): paket, berakhir kapan, masa tenggang.
3. Tombol per harga: "Pilih" / "Perpanjang" (paket + interval sama dengan yang aktif) / "Ganti paket". Hanya OWNER yang bisa membayar; ADMIN melihat saja.

### 8.2 Checkout

```
POST /businesses/:businessId/subscription/checkout { planPriceId }
 → { paymentId, amount, expiresAt, snapToken, redirectUrl }
snapToken ada  → popup Snap;   null → redirect ke redirectUrl
Setelah popup ditutup / kembali:
 poll GET /businesses/:businessId/subscription/payments/:paymentId (tiap 3 detik, maks ±2 menit)
   PAID    → "Pembayaran berhasil", muat ulang entitlement, tampilkan invoice (data.invoice)
   PENDING → "Menunggu pembayaran" (VA/transfer bisa dibayar belakangan sampai expiresAt)
   FAILED / EXPIRED → "Pembayaran gagal / kedaluwarsa", tombol coba lagi
```

- Simpan `paymentId` terakhir (mis. `localStorage`) supaya halaman langganan bisa menampilkan "pembayaran menunggu" setelah user kembali dari halaman bayar.
- Perpanjangan disambung dari akhir periode lama: tampilkan "periode baru sampai {tanggal}" dari respons, jangan dihitung sendiri.
- Error: `400 plan_price_not_payable` (Free), `503 payment_gateway_unavailable` ("Pembayaran online belum tersedia, hubungi kami"), `502 payment_gateway_error` (coba lagi).

### 8.3 Riwayat invoice

| Layar | Endpoint |
|---|---|
| Daftar invoice | `GET /businesses/:businessId/subscription/invoices?page=&pageSize=` |
| Detail / cetak | `GET /businesses/:businessId/subscription/invoices/:invoiceId` |

- Halaman detail dirender sebagai **dokumen cetak** (CSS `@media print`, ukuran A4): penerbit (sembunyikan bila `issuer` `null`), ditagihkan ke, nomor & tanggal, paket + periode, subtotal, diskon, PPN, total, metode & referensi pembayaran, cap "LUNAS" (atau "DIKEMBALIKAN" bila `status = REFUNDED`).
- PDF lewat "Simpan sebagai PDF" di dialog cetak browser. Backend tidak membuat PDF.
- Business baru di paket Free tidak punya invoice; tampilkan "Belum ada pembayaran".

**Selesai bila:** owner Free bisa upgrade ke Basic lewat Midtrans sandbox, fitur (KDS, bayar online) langsung terbuka tanpa logout, invoice muncul di riwayat dan bisa dicetak.

---

## Fase 9 · Saldo, rekening & penarikan (`/b/:businessId/outlet/:outletId/saldo`)

Saldo berasal dari pembayaran **online** pelanggan (QR). Uang tunai dan QRIS statis tidak masuk saldo. Detail: [26 · Saldo & Penarikan](26-saldo-penarikan.md).

| Layar | Endpoint | Siapa |
|---|---|---|
| Ringkasan saldo (tersedia, pending, utang refund) | `GET /outlets/:outletId/balance` | MANAGER ke atas |
| Riwayat mutasi | `GET /outlets/:outletId/balance/transactions` | MANAGER ke atas |
| Rekening pencairan | `GET /outlets/:outletId/bank-account` (nomor ter-mask) | MANAGER ke atas |
| Tambah / ganti rekening | `POST /auth/otp { purpose: "BANK_ACCOUNT" }` → `PUT /outlets/:outletId/bank-account` + `otpCode` | OWNER |
| Riwayat penarikan | `GET /outlets/:outletId/withdrawals` (filter `status`, `from`, `to`) | MANAGER ke atas |
| Ajukan penarikan | `POST /auth/otp { purpose: "WITHDRAWAL" }` → `POST /outlets/:outletId/withdrawals` + `otpCode` | OWNER |

- **Alur OTP** (dipakai juga di fase 11): tombol "Kirim kode" → input 6 digit → kirim aksi. Tombol kirim ulang nonaktif 60 detik. Error `otp_invalid` → "Kode salah atau kedaluwarsa".
- Rekening baru berstatus menunggu verifikasi super admin; penarikan hanya bisa ke rekening terverifikasi. Tampilkan status dan alasan penolakan bila ada.
- Tampilkan minimal penarikan dan biaya dari respons/aturan backend; jelaskan bahwa dana online ditahan beberapa hari (saldo pending) sebelum bisa ditarik.

**Selesai bila:** owner bisa mendaftarkan rekening, super admin memverifikasinya (fase 12), lalu owner menarik saldo dengan OTP dan melihat statusnya berubah sampai selesai.

---

## Fase 10 · Laporan (`/b/:businessId/laporan`)

Detail: [27 · Laporan](27-laporan.md).

| Laporan | Endpoint | Paket |
|---|---|---|
| Ringkasan (penjualan, jumlah order, metode bayar, dll.) | `GET /outlets/:outletId/reports/summary` | Semua |
| Per hari (grafik garis/batang) | `GET .../reports/daily` | Semua |
| Produk terlaris | `GET .../reports/top-products` | Semua |
| Jam ramai | `GET .../reports/hourly` | Pro |
| Per kategori | `GET .../reports/categories` | Pro |
| Ekspor CSV | `GET .../reports/orders.csv` (unduh file) | Pro |
| Perbandingan antar outlet | `GET /businesses/:businessId/reports/outlets` | Pro, OWNER/ADMIN |

- Filter rentang tanggal `from` / `to` (format `YYYY-MM-DD`, dalam timezone outlet). Preset: hari ini, kemarin, 7 hari, bulan ini, bulan lalu.
- Laporan Pro di paket lain: tampilkan pratinjau terkunci + ajakan upgrade, bukan pesan error.
- CSV: buka URL langsung (cookie ikut terkirim) atau `fetch` lalu simpan sebagai blob.

**Selesai bila:** angka ringkasan cocok dengan rekap shift dan daftar order untuk hari yang sama.

---

## Fase 11 · Hapus akun, tutup usaha, business disuspend

| Fitur | Alur | Dokumen |
|---|---|---|
| Hapus akun | Profil → `POST /auth/otp { purpose: "ACCOUNT_DELETION" }` → `POST /auth/me/deletion { otpCode }` → 202, sesi habis → ke login. `409 account_has_business` → arahkan ke tutup usaha untuk usaha di `fields.businesses` | [33](33-hapus-akun-data-pribadi.md) |
| Tutup usaha | `GET /businesses/:businessId/close-check` → tampilkan syarat yang belum terpenuhi; tombol aktif hanya bila `closable: true` → OTP `BUSINESS_CLOSE` → `POST .../close { confirmName, otpCode }` | [33](33-hapus-akun-data-pribadi.md#tutup-usaha) |
| Business disuspend | `403 business_suspended` di endpoint mana pun, atau `suspended: true` di `GET /businesses`, atau event `business:suspended` → halaman "Usaha dinonaktifkan sementara, hubungi dukungan" | [28](28-panel-super-admin.md#suspend-business) |
| Business ditutup | Event `business:closed` di POS/KDS, atau 404 → keluar ke pemilihan business | [33](33-hapus-akun-data-pribadi.md) |

Konfirmasi tutup usaha harus kuat: ketik nama usaha, jelaskan bahwa tindakan ini permanen dan data transaksi tetap disimpan sesuai kewajiban pembukuan.

---

## Fase 12 · Panel super admin (`/admin`)

Hanya untuk `role === "SUPER_ADMIN"`. Detail: [28 · Panel Super Admin](28-panel-super-admin.md).

| Menu | Endpoint |
|---|---|
| Dashboard | `GET /admin/dashboard` |
| Business: daftar, detail | `GET /admin/businesses`, `GET /admin/businesses/:id` |
| Suspend / aktifkan | `POST /admin/businesses/:id/suspend { reason }`, `.../unsuspend` |
| Aktivasi paket manual | `POST /admin/businesses/:id/subscription` dengan `mode` `PAID` (form: paket, interval, nominal, metode, tanggal bayar, referensi) atau `COMPLIMENTARY` (form: paket, interval, alasan) ([22](22-paket-langganan.md#aktivasi-manual-oleh-super-admin)) |
| Invoice business | `GET /admin/businesses/:id/invoices`, `GET /admin/invoices/:id` (pakai ulang komponen cetak fase 8) |
| User: daftar, nonaktifkan | `GET /admin/users`, `PATCH /admin/users/:id/status` |
| Verifikasi rekening | `GET /admin/bank-accounts`, `POST .../:id/verify`, `POST .../:id/reject { reason }` |
| Penarikan | `GET /admin/withdrawals`, `POST .../:id/process`, `.../complete { transferReference }`, `.../reject`, `.../fail` |
| Antrean perlu refund | `GET /admin/payments/needs-refund`, `POST /admin/payments/:id/mark-refunded` |
| Audit log | `GET /admin/audit-logs` (filter) |
| Job manual | `POST /admin/balances/settle`, `POST /admin/subscriptions/run-jobs` |

Semua aksi yang mengubah data (suspend, aktivasi paket, penarikan selesai, tolak rekening) wajib dialog konfirmasi yang menyebut nama business dan nominal. Alasan suspend bersifat internal: jangan ditampilkan di aplikasi tenant.

---

## Fase 13 · Uji menyeluruh & rilis

### Skenario uji end-to-end

Jalankan di staging dengan Midtrans sandbox dan akun email sungguhan:

1. Owner register → verifikasi → buat usaha → buat outlet → menu → harga → meja → cetak QR → undang manager, kasir, dapur.
2. Staf menerima email, membuat password, login, langsung masuk POS/KDS.
3. Upgrade ke Basic lewat Midtrans → invoice terbit → KDS dan bayar online di QR terbuka.
4. Pelanggan scan QR → pesan → bayar online → tiket di KDS → selesai → saldo pending bertambah.
5. Kasir: buka shift → order POS → tambah item → diskon → bayar tunai → struk → refund tunai → tutup shift.
6. Dapur menandai item tidak tersedia → kasir mendapat peringatan → void / refund.
7. Laporan hari itu cocok dengan transaksi.
8. Rekening → verifikasi super admin → penarikan dengan OTP → super admin selesaikan.
9. Uji jaringan putus di POS (DevTools offline) saat bayar → kirim ulang tidak dobel.
10. Uji di perangkat nyata: HP Android/iOS (QR), tablet kasir, printer thermal.

### Checklist rilis

- [ ] Frontend dan API **satu domain induk** (mis. `app.domainkamu.com` dan `api.domainkamu.com`). Cookie sesi memakai `SameSite=Lax`, jadi frontend di domain lain (mis. `*.vercel.app` dengan API di domain sendiri) tidak akan menerima sesi.
- [ ] `WEB_ORIGIN` backend = URL frontend production persis (https, tanpa `/` di akhir). Semua bagian (dashboard, POS, KDS, QR, admin) di origin ini.
- [ ] Origin production terdaftar di Google *Authorized JavaScript origins*.
- [ ] Midtrans production: *Finish Redirect URL* mengarah ke halaman frontend, Notification URL ke `https://API_DOMAIN/api/v1/webhooks/midtrans` ([35](35-deploy-vps.md)).
- [ ] Gambar produk tampil dari domain media production (`img.` untuk R2).
- [ ] Halaman Kebijakan Privasi dan Syarat & Ketentuan tersedia dan ditautkan di register serta halaman QR.
- [ ] Tidak ada token, secret, atau server key di kode frontend (hanya `GOOGLE_CLIENT_ID` dan Midtrans *client key* yang memang publik).
- [ ] Error tak terduga tercatat (mis. Sentry) tanpa mengirim isi form sensitif.

---

## Lampiran A · Menu per role

| Menu | OWNER | ADMIN | MANAGER | CASHIER | KITCHEN_STAFF |
|---|---|---|---|---|---|
| Profil usaha, outlet, admin business | ✔ | ✔ (tanpa kelola admin) | – | – | – |
| Katalog master | ✔ | ✔ | – | – | – |
| Harga & menu outlet, meja, staf outlet, pajak, struk | ✔ | ✔ | ✔ (tanpa kelola MANAGER) | – | – |
| POS | ✔ | ✔ | ✔ | ✔ | – |
| KDS | ✔ | ✔ | ✔ | – | ✔ |
| Tandai habis | ✔ | ✔ | ✔ | ✔ | ✔ |
| Diskon, refund, riwayat shift | ✔ | ✔ | ✔ | – | – |
| Laporan, saldo, riwayat penarikan | ✔ | ✔ | ✔ | – | – |
| Rekening & ajukan penarikan | ✔ | – | – | – | – |
| Langganan: lihat & invoice | ✔ | ✔ | – | – | – |
| Langganan: bayar | ✔ | – | – | – | – |
| Tutup usaha | ✔ | – | – | – | – |

Backend tetap memeriksa semua akses; tabel ini untuk menyembunyikan menu yang pasti ditolak. Lihat [21 · Role](21-multi-tenant.md#role) dan kolom Akses di [10](10-referensi-api.md#endpoint-qrave).

## Lampiran B · Polling vs realtime

| Layar | Cara mendapat perubahan |
|---|---|
| POS | Socket.IO room kasir + muat ulang REST setelah reconnect |
| KDS | Socket.IO room dapur + muat ulang REST setelah reconnect |
| Menu QR pelanggan | Polling REST (status pesanan & pembayaran) |
| Status pembayaran langganan | Polling REST setelah popup/halaman bayar ditutup |
| Dashboard, laporan, admin | Muat saat halaman dibuka + tombol refresh |

Realtime butuh backend yang berjalan sebagai server tetap (Docker/VPS), bukan serverless ([29](29-realtime.md#butuh-server-yang-berjalan-terus)).
