# 11 · Kode Error

Semua error berbentuk:

```json
{ "error": { "code": "kode_mesin", "message": "Pesan untuk developer", "fields": { } } }
```

**Frontend sebaiknya memakai `code`**, bukan `message`, untuk menentukan tampilan dan teks ke user. `message` berbahasa Inggris, ditujukan untuk developer, dan bisa berubah.

## Umum

| Status | Kode | Arti | Sumber |
|---|---|---|---|
| 400 | `validation_failed` | Input tidak valid. Detail per field ada di `fields` | `validateBody`, `parseOrThrow`, `ZodError` |
| 400 | `invalid_request` | Body bukan JSON yang valid | body-parser |
| 403 | `csrf_blocked` | Request non-GET tanpa header `X-Requested-With` | `requireCsrfHeader` |
| 404 | `not_found` | Route tidak ada, atau record tidak ditemukan (Prisma `P2025`) | handler 404, `errorHandler` |
| 409 | `conflict` | Bentrok unique constraint (`P2002`, `fields` berisi kolomnya) atau foreign key (`P2003`) | `errorHandler` |
| 413 | `payload_too_large` | Body lebih dari 100 KB, atau file foto lebih dari 5 MB | body-parser, `src/middlewares/upload.ts` |
| 400 | `invalid_idempotency_key` | Header `Idempotency-Key` bukan 8–128 karakter huruf/angka/`-`/`_` | `src/lib/idempotency.ts` |
| 422 | `idempotency_key_reused` | `Idempotency-Key` sudah dipakai untuk request dengan isi berbeda. Buat key baru untuk aksi baru | `src/lib/idempotency.ts` |
| 4xx | `client_error` | Error 4xx lain dari library | `errorHandler` |
| 429 | `too_many_attempts` | Melebihi rate limit | `rateLimit.ts` |
| 500 | `internal_error` | Error tak terduga. Detailnya **hanya** di log server | `errorHandler` |

## Autentikasi & sesi

| Status | Kode | Arti | Saran tindakan frontend |
|---|---|---|---|
| 401 | `unauthenticated` | Belum login, access token tidak valid/kedaluwarsa, atau akun nonaktif | Coba `/auth/refresh` sekali. Kalau gagal, arahkan ke login |
| 401 | `invalid_credentials` | Email/password salah (pesan sengaja disamakan untuk semua penyebab) | "Email atau password salah" |
| 401 | `invalid_session` | Refresh token tidak valid, dicabut, atau kedaluwarsa | Arahkan ke login |
| 403 | `email_not_verified` | Password benar, tapi email belum diverifikasi | Tampilkan tombol "Kirim ulang email verifikasi" |
| 403 | `account_disabled` | Akun dinonaktifkan (login Google) | "Akun dinonaktifkan, hubungi admin" |

## Registrasi & verifikasi

| Status | Kode | Arti |
|---|---|---|
| 400 | `invalid_verification_token` | Link verifikasi tidak valid, sudah dipakai, atau kedaluwarsa. Tawarkan kirim ulang dan link ke login |

## Password

| Status | Kode | Arti |
|---|---|---|
| 400 | `wrong_password` | Password saat ini salah (change password). `fields.currentPassword` terisi |
| 400 | `invalid_reset_token` | Link reset tidak valid, sudah dipakai, atau kedaluwarsa. Tawarkan minta link baru |

### Pesan di dalam `fields` (validasi password)

| Pesan | Arti |
|---|---|
| `password_too_short` | Kurang dari 12 karakter |
| `password_too_long` | Lebih dari 72 byte |
| `password_same_as_current` | Password baru sama dengan yang lama (`fields.newPassword`) |

## Login Google

| Status | Kode | Arti |
|---|---|---|
| 401 | `invalid_google_token` | ID token palsu, rusak, kedaluwarsa, atau untuk Client ID lain |
| 401 | `google_email_not_verified` | Akun Google tidak memiliki email terverifikasi |
| 409 | `google_account_conflict` | Email sudah tertaut ke akun Google yang berbeda |

## Otorisasi & admin

| Status | Kode | Arti |
|---|---|---|
| 403 | `forbidden` | Sudah login, tapi role tidak cukup |
| 400 | `cannot_change_own_status` | Admin mencoba mengubah status dirinya sendiri |
| 409 | `user_deleted` | Akun sudah dihapus (dianonimkan), tidak bisa diaktifkan lagi |
| 403 | `cannot_delete_super_admin` | `SUPER_ADMIN` tidak bisa menghapus akunnya sendiri |
| 409 | `account_has_business` | Hapus akun ditolak karena user masih OWNER business yang belum ditutup. `fields.businesses` = daftar usahanya |
| 403 | `cannot_change_super_admin` | Mencoba mengubah status `SUPER_ADMIN` lain |
| 404 | `user_not_found` | User tidak ditemukan |

## Kode error Qrave

Kode di bawah berasal dari modul domain Qrave (`src/modules/*`, `src/lib/*`, `src/middlewares/*`). Kode umum di atas (`validation_failed`, `not_found`, `forbidden`, `conflict`, dan seterusnya) juga dipakai di modul ini. Detail alur per endpoint ada di dokumen domain 21 s.d. 30.

### Tenant & akses

| Status | Kode | Arti | Kapan terjadi |
|---|---|---|---|
| 404 | `not_found` | Business/outlet tidak ditemukan **atau** user tidak punya akses | `loadBusinessContext` / `loadOutletContext`: ID bukan UUID, business/outlet nonaktif, atau user bukan anggota. Sengaja 404 (bukan 403) supaya keberadaan data tenant lain tidak bocor |
| 403 | `forbidden` | Anggota tenant, tapi role tidak cukup | `requireBusinessRole`, `requireOutletRole`. Juga di service: MANAGER outlet mengelola staf ber-role MANAGER (`fields.role: ["manager_requires_business_admin"]`), atau kasir membatalkan order yang sedang dimasak |
| 400 | `invalid_reference` | ID di body tidak ditemukan di business/outlet yang sama | `assertAllFound` (mis. `categoryId`, `modifierGroupIds`), `tableId` order POS tidak ada / nonaktif. `fields` berisi ID yang hilang |

### Paket & langganan

| Status | Kode | Arti | Kapan terjadi |
|---|---|---|---|
| 403 | `plan_feature_unavailable` | Paket business tidak punya fitur ini | `requireFeature` (`kds`, `advancedReports`), dan pembayaran online publik tanpa fitur `onlinePayment`. `fields.feature` berisi nama fitur |
| 403 | `plan_limit_reached` | Kuota paket habis | Tambah outlet (`fields.outlets: ["max_N"]`) atau tambah user baru ke business (`fields.users: ["max_N"]`) melebihi batas paket |
| 404 | `plan_price_not_found` | Harga paket tidak ada atau tidak aktif | Checkout langganan, aktivasi manual oleh super admin |
| 400 | `plan_price_not_payable` | Harga paket gratis, tidak perlu dibayar | Checkout paket dengan total 0 (`fields.planPriceId: ["free_plan"]`), atau aktivasi manual `mode: PAID` untuk paket FREE (`fields.planCode`) |
| 404 | `business_not_found` | Business tidak ditemukan | Super admin: detail business, aktivasi langganan manual, suspend/unsuspend |
| 409 | `business_already_suspended` | Business sudah disuspend | Super admin: suspend business yang sudah disuspend |
| 409 | `business_not_suspended` | Business tidak sedang disuspend | Super admin: unsuspend business yang aktif |

### Business, outlet & anggota

| Status | Kode | Arti | Kapan terjadi |
|---|---|---|---|
| 404 | `user_not_found` | Email belum terdaftar atau akun nonaktif | Tambah ADMIN business (`fields.email: ["not_registered"]`). Tambah staf outlet dengan email milik akun nonaktif |
| 400 | `validation_failed` | Nama wajib untuk akun baru | Tambah staf outlet dengan email yang belum terdaftar tanpa `name` (`fields.name: ["required_for_new_account"]`) |
| 409 | `already_member` | User sudah anggota business / outlet ini | Tambah anggota business atau staf outlet |
| 409 | `already_business_member` | User sudah punya akses sebagai OWNER/ADMIN business | Tambah staf outlet untuk user yang sudah anggota business |
| 403 | `cannot_remove_owner` | OWNER business tidak bisa dihapus | Hapus anggota business ber-role OWNER |
| 403 | `business_suspended` | Business disuspend super admin | Anggota business/outlet memanggil endpoint `/businesses/:id/...` atau `/outlets/:id/...`. Orang luar tetap 404. Realtime: ack `error: "business_suspended"` |
| 409 | `business_not_closable` | Business belum bisa ditutup | `POST /businesses/:id/close` saat saldo outlet belum 0, ada penarikan berjalan, shift terbuka, atau pembayaran online menunggu. `fields` berisi penghalangnya |
| 409 | `duplicate_payment_reference` | Referensi pembayaran sudah pernah dicatat | Super admin: aktivasi manual `PAID` dengan `reference` yang sama (`fields.reference: ["already_exists"]`) |
| 409 | `business_closed` | Business sudah ditutup owner | Super admin: suspend/unsuspend atau aktivasi paket manual pada business yang ditutup |
| 403 | `owner_business_suspended` | Pemilik business yang disuspend tidak bisa membuat business baru | `POST /businesses` oleh OWNER business yang disuspend |
| 409 | `account_already_active` | Staf sudah membuat password | Kirim ulang link "buat password" untuk staf yang akunnya sudah aktif |
| 429 | `too_many_requests` | Terlalu cepat meminta ulang | Kirim ulang link "buat password" kurang dari 60 detik sejak kiriman terakhir |

### Katalog & menu

| Status | Kode | Arti | Kapan terjadi |
|---|---|---|---|
| 400 | `validation_failed` | Aturan modifier group salah | `minSelection` lebih besar dari `maxSelection` |
| 409 | `conflict` | Data kembar | Nama kategori, SKU produk, nama varian, nama meja, atau kode outlet sudah dipakai (unique constraint, `fields` berisi kolomnya) |
| 409 | `conflict` | Foto produk diubah request lain | Dua upload/hapus foto produk yang sama berjalan bersamaan. Coba lagi |
| 422 | `invalid_image` | File bukan gambar yang didukung | Upload foto produk bukan JPEG/PNG/WebP, atau filenya rusak |
| 409 | `stock_not_tracked` | Stok barang ini belum dilacak | Catat perubahan stok sebelum pelacakan dinyalakan |
| 409 | `stock_already_tracked` | Stok sudah dilacak | Menyalakan pelacakan dua kali. Untuk mengubah jumlah, catat `CORRECTION` |
| 409 | `stock_per_variant` | Produk bervarian | Stok harus dilacak per varian: kirim `variantId` |
| 409 | `insufficient_stock` | Melebihi sisa stok | `WASTE` lebih besar dari sisa. `fields.quantity: ["maximum_<sisa>"]` |

### Order & dapur

| Status | Kode | Arti | Kapan terjadi |
|---|---|---|---|
| 400 | `invalid_order_items` | Sebagian item tidak bisa dipesan | Buat order (QR/POS). Semua kesalahan dikumpulkan di `fields`, kunci `items.<i>.productId` / `items.<i>.variantId` / `items.<i>.modifierOptionIds`. Pesan: `not_available`, `sold_out`, `insufficient_stock:<sisa>`, `required`, `not_allowed`, `option_not_available:<id>`, `selection_out_of_range:<grup>:<min>-<max>` |
| 409 | `invalid_status_transition` | Perubahan status tidak diizinkan | Ubah status / batalkan order, ubah status tiket atau item dapur, tandai item tidak tersedia saat item sudah `READY`/`CANCELLED`. `fields.status: ["DARI->KE"]` |
| 409 | `conflict` | Order diubah request lain di saat yang sama | Ubah status / batalkan order bersamaan. Muat ulang lalu coba lagi |
| 409 | `order_unpaid` | Order belum lunas | Ubah status order ke `COMPLETED` sebelum ada pembayaran `PAID` |
| 409 | `order_paid` | Order sudah dibayar | Batalkan order yang sudah lunas. Harus lewat refund |
| 404 | `not_found` | QR tidak bisa dipakai | Endpoint `/public/...`: QR tidak dikenal, meja/outlet/business nonaktif, atau paket tanpa fitur `qrOrdering` |

### Pembayaran & refund

| Status | Kode | Arti | Kapan terjadi |
|---|---|---|---|
| 409 | `order_not_payable` | Status order tidak bisa dibayar | Catat pembayaran kasir, atau mulai pembayaran online saat order bukan `PENDING_PAYMENT`. `fields.status` berisi status order |
| 409 | `order_already_paid` | Order sudah punya pembayaran `PAID` | Catat pembayaran kasir / mulai bayar online / hapus item, tambah item, atau diskon untuk order yang sudah lunas |
| 400 | `insufficient_cash` | Uang tunai kurang dari total | Pembayaran `CASH` dengan `cashReceived` < total (`fields.cashReceived: ["minimum_<total>"]`) |
| 409 | `payment_not_refundable` | Pembayaran tidak bisa direfund di sini | Refund pembayaran yang bukan `PAID`, atau pembayaran lewat gateway (harus lewat gateway) |
| 409 | `order_partially_refunded` | Sebagian item sudah direfund tunai | Refund penuh untuk order yang sudah punya refund tunai. Sisa item direfund tunai juga |
| 409 | `order_not_refundable` | Order belum lunas atau dibatalkan | Refund tunai untuk order tanpa pembayaran `PAID` atau berstatus `CANCELLED` |
| 404 | `order_item_not_found` | Item tidak ada di order ini | Refund tunai dengan `itemIds` yang salah |
| 409 | `item_already_voided` | Item sudah direfund / dihapus | Refund tunai atau hapus item untuk item yang `voidedAt`-nya sudah terisi |
| 409 | `order_needs_attention` | Order masih punya item yang ditandai dapur tidak tersedia | Catat pembayaran sebelum item itu dihapus (`void-items`) |
| 409 | `order_not_editable` | Order sudah `CANCELLED`/`COMPLETED` | Hapus item, tambah item, atau diskon pada order yang sudah selesai atau batal |
| 400 | `discount_exceeds_subtotal` | Diskon nominal lebih besar dari subtotal order (`fields.value` = `maximum_<subtotal>`) | `PUT .../discount` |
| 409 | `shift_not_open` | Tidak ada shift kasir yang buka | Bayar tunai, refund tunai (per item / penuh), kas masuk/keluar, tutup shift. Lihat [32](32-shift-kasir.md) |
| 409 | `shift_already_open` | Outlet sudah punya shift yang buka | Buka shift |
| 409 | `insufficient_drawer_cash` | Kas keluar melebihi kas sistem di laci (`fields.amount` = `maximum_<kas>`) | Kas keluar |
| 409 | `order_not_printable` | Struk untuk order batal tanpa pembayaran; slip dapur untuk order `CANCELLED`/`PENDING_PAYMENT` (`fields.status`) | [31](31-struk-cetak.md) |
| 409 | `order_would_be_empty` | Semua item yang tersisa akan terhapus | `void-items` untuk seluruh item; pakai cancel order |
| 503 | `payment_gateway_unavailable` | Gateway belum dikonfigurasi | Checkout langganan, bayar online, atau webhook untuk gateway yang tidak dikenal / env-nya kosong. Juga bayar online lewat Piti saat business belum punya mitra `live` |
| 502 | `payment_gateway_error` | Request ke gateway gagal | Gateway membalas error. Detail hanya di log server |
| 401 | `invalid_signature` | Signature webhook tidak cocok | `POST /webhooks/midtrans` dan `/webhooks/doku` dengan signature salah |
| 400 | `validation_failed` | Body webhook tidak sesuai format | Body notifikasi gateway tidak lolos validasi |

### OTP

| Status | Kode | Arti | Kapan terjadi |
|---|---|---|---|
| 400 | `otp_invalid` | Kode OTP salah atau tidak berlaku | Ganti rekening / ajukan penarikan / hapus akun / tutup usaha. `fields.otpCode: ["invalid"]` plus `fields.remainingAttempts` kalau masih bisa dicoba. `["expired"]` kalau kode kedaluwarsa (10 menit), sudah dipakai, belum pernah diminta, atau sudah salah 5 kali |
| 429 | `too_many_requests` | Minta kode terlalu cepat | `POST /auth/otp` kurang dari 60 detik sejak kode terakhir untuk `purpose` yang sama |

### Saldo, rekening & penarikan

| Status | Kode | Arti | Kapan terjadi |
|---|---|---|---|
| 409 | `withdrawal_in_progress` | Masih ada penarikan berjalan | Ganti rekening atau ajukan penarikan baru saat ada penarikan `PENDING`/`PROCESSING` |
| 409 | `bank_account_not_verified` | Rekening belum ada atau belum diverifikasi | Ajukan penarikan |
| 400 | `amount_too_small` | Nominal di bawah minimum | Ajukan penarikan (`fields.amount: ["minimum_N"]`, minimum = maks(`WITHDRAWAL_MIN_AMOUNT`, `WITHDRAWAL_FEE` + 1)) |
| 409 | `outstanding_refund` | Masih ada utang refund | Ajukan penarikan saat ada `REFUND_DEBIT` berstatus `PENDING` |
| 409 | `insufficient_balance` | Saldo tersedia kurang | Ajukan penarikan melebihi saldo tersedia (`fields.availableBalance`) |
| 409 | `invalid_status` | Status sudah berubah | Super admin verifikasi/tolak rekening yang tidak lagi menunggu verifikasi, atau memproses/menyelesaikan/menolak/menggagalkan penarikan dari status yang salah. `fields.status` berisi status sekarang |

### Panel super admin

| Status | Kode | Arti | Kapan terjadi |
|---|---|---|---|
| 404 | `payment_not_found` | Pembayaran tidak ada di antrean "perlu refund" | `POST /admin/payments/:id/mark-refunded` untuk pembayaran tanpa `refundRequiredAt` |
| 409 | `already_refunded` | Sudah ditandai dikembalikan | `mark-refunded` untuk pembayaran yang `refundedAt`-nya sudah terisi |

### Laporan

| Status | Kode | Arti | Kapan terjadi |
|---|---|---|---|
| 400 | `validation_failed` | Rentang tanggal salah | `from` setelah `to` (`fields.from`), atau rentang lebih dari 366 hari (`fields.to`) |

## Kode sukses

Respons sukses juga membawa `code` di level atas:

| Kode | Endpoint |
|---|---|
| `registration_received` | `POST /auth/register` |
| `email_verified` | `POST /auth/verify-email` |
| `verification_sent` | `POST /auth/resend-verification` |
| `login_success` | `POST /auth/login`, `POST /auth/google` |
| `reset_email_sent` | `POST /auth/forgot-password` |
| `password_reset` | `POST /auth/reset-password` |

`change-password`, `me`, dan endpoint admin tidak mengirim `code`, hanya `success` (plus `message`/`data`).

## Menambah kode error baru

Lempar `HttpError` dari service:

```ts
throw new HttpError(409, "slug_taken", { slug: ["already_used"] }, "Slug is already used");
```

Gunakan `snake_case` yang deskriptif, lalu catat kode baru itu di dokumen ini.
