# 10 · Referensi API

## Konvensi umum

| Hal | Nilai |
|---|---|
| Base URL | `http://localhost:4000/api/v1` (sesuaikan `PORT` dan domain) |
| Format body | JSON (`Content-Type: application/json`), maksimal 100 KB |
| Header wajib untuk method non-GET/HEAD/OPTIONS | `X-Requested-With: <nilai apa pun>`, misalnya `XMLHttpRequest`. Tanpa header ini → `403 csrf_blocked` |
| Autentikasi | Cookie `access_token` (otomatis dari browser), atau header `Authorization: Bearer <access_token>` |
| Cookie dari browser | Wajib `credentials: "include"` (fetch) / `withCredentials: true` (axios) |
| Respons sukses | `{ "success": true, "code"?, "message"?, "data"?, "meta"? }` |
| Respons error | `{ "error": { "code", "message", "fields"? } }` |

Kolom **Rate limit** di bawah: semua limiter dihitung per IP. Jendela 15 menit, kecuali `publicLimiter` (1 menit). Endpoint yang memakai limiter yang sama **berbagi kuota**. Di `NODE_ENV=test` semua limiter dilewati.

| Limiter | Batas | Dipakai oleh |
|---|---|---|
| `loginLimiter` | 10 / 15 menit | `/auth/login`, `/auth/google` |
| `emailLimiter` | 5 / 15 menit | `/auth/register`, `/auth/resend-verification`, `/auth/forgot-password`, `/auth/otp` |
| `passwordResetLimiter` | 10 / 15 menit | `/auth/reset-password` |
| `publicLimiter` | 120 / 1 menit | Semua endpoint `/public/...` (halaman pelanggan scan QR) |

Melebihi batas → `429 too_many_attempts`. Respons juga menyertakan header `RateLimit` dan `RateLimit-Policy` (standar *draft-7*).

### Header `Idempotency-Key` (aman dikirim ulang)

Opsional, untuk aksi yang tidak boleh tercatat dobel bila request dikirim ulang (timeout, koneksi putus, antrean offline):

| Endpoint | Scope key |
|---|---|
| `POST /outlets/:outletId/orders` | Per outlet |
| `POST /outlets/:outletId/orders/:orderId/items` | Per outlet |
| `POST /outlets/:outletId/orders/:orderId/payments` | Per outlet |
| `POST /outlets/:outletId/orders/:orderId/cash-refunds` | Per outlet |
| `POST /public/tables/:qrToken/orders` | Per meja |

Aturannya:

- Client membuat **satu key unik per aksi** (mis. UUID; 8–128 karakter huruf, angka, `-`, `_`) dan memakai key yang **sama** saat mengirim ulang aksi itu. Aksi baru = key baru.
- Request pertama dijalankan biasa. Respons suksesnya disimpan di transaksi yang sama dengan datanya.
- Request ulang dengan key dan isi yang sama → **respons yang sama persis** (status sama, mis. 201) plus header `Idempotent-Replayed: true`. Tidak ada data baru, tidak ada event realtime atau email ulang.
- Key sama tapi isi (body / `orderId`) berbeda → `422 idempotency_key_reused`. Format key salah → `400 invalid_idempotency_key`.
- Request yang **gagal** (4xx/5xx) tidak disimpan, jadi boleh dicoba lagi dengan key yang sama setelah diperbaiki.
- Dua request paralel dengan key sama: yang kedua menunggu yang pertama selesai, lalu mendapat respons yang sama.
- Key disimpan 7 hari (`IDEMPOTENCY_RETENTION_DAYS`), lalu dihapus job terjadwal. Setelah itu key yang sama dianggap aksi baru.
- Tanpa header → perilaku biasa (mis. bayar dua kali → `409 order_already_paid`).

## Ringkasan endpoint

| Method | Path | Auth | Rate limit | Sukses |
|---|---|---|---|---|
| GET | `/api/health` | – | – | 200 |
| POST | `/auth/register` | – | email | 202 |
| POST | `/auth/verify-email` | – | – | 200 |
| POST | `/auth/resend-verification` | – | email | 202 |
| POST | `/auth/login` | – | login | 200 |
| POST | `/auth/google` | – | login | 200 |
| POST | `/auth/refresh` | cookie refresh | – | 204 |
| POST | `/auth/logout` | cookie refresh (opsional) | – | 204 |
| POST | `/auth/logout-all` | login | – | 204 |
| GET | `/auth/me` | login | – | 200 |
| PATCH | `/auth/me` | login | – | 200 |
| POST | `/auth/change-password` | login | – | 200 |
| POST | `/auth/forgot-password` | – | email | 202 |
| POST | `/auth/reset-password` | – | reset | 200 |
| POST | `/auth/otp` | login | email | 204 |
| POST | `/auth/me/deletion` | login | – | 202 |
| GET | `/admin/users` | SUPER_ADMIN | – | 200 |
| PATCH | `/admin/users/:id/status` | SUPER_ADMIN | – | 200 |

Tabel di atas hanya endpoint auth, profil, dan admin user. Endpoint domain Qrave (business, outlet, katalog, order, pembayaran, saldo, dan seterusnya) ada di bagian [Endpoint Qrave](#endpoint-qrave).

Selain error yang tercantum per endpoint, setiap endpoint di `/api/v1` bisa mengembalikan `403 csrf_blocked` (non-GET tanpa header), `400 invalid_request` (JSON rusak), `413 payload_too_large`, `429 too_many_attempts` (yang punya limiter), dan `500 internal_error`.

---

## Health

### `GET /api/health`

Di luar `/api/v1`, tidak butuh header CSRF. Menjalankan `SELECT 1` ke database, dan `PING` ke Redis bila `REDIS_URL` diisi.

| Status | Body |
|---|---|
| 200 | `{ "ok": true, "db": "up", "redis": "disabled" }` (tanpa Redis) atau `"redis": "up"` |
| 503 | `{ "ok": false, "db": "down", "redis": "…" }` |
| 503 | `{ "ok": false, "db": "up", "redis": "down" }`: Redis dikonfigurasi tapi tidak terjangkau |

Cocok untuk health check load balancer atau uptime monitor.

---

## Registrasi & verifikasi

### `POST /auth/register`

```json
{ "name": "Sari", "email": "sari@example.com", "password": "password-minimal-12" }
```

| Field | Aturan |
|---|---|
| `name` | string, di-trim, 1–100 |
| `email` | email valid, di-trim & dijadikan huruf kecil |
| `password` | 12 karakter s.d. 72 byte |

**202**, selalu sama apa pun kondisi email-nya:
```json
{ "success": true, "code": "registration_received", "message": "Please check your email to verify your account" }
```

| Error | Kode |
|---|---|
| 400 | `validation_failed` (`fields` berisi `password_too_short` / `password_too_long` / format email) |

Detail perilaku: [05-registrasi-verifikasi-email.md](05-registrasi-verifikasi-email.md).

### `POST /auth/verify-email`

```json
{ "token": "<nilai token dari link email>" }
```

**200**
```json
{ "success": true, "code": "email_verified", "message": "Email verified, please login" }
```

| Error | Kode |
|---|---|
| 400 | `validation_failed` (token kosong atau lebih dari 256 karakter) |
| 400 | `invalid_verification_token` (tidak ditemukan, sudah dipakai, kedaluwarsa, atau bukan token verifikasi) |

### `POST /auth/resend-verification`

```json
{ "email": "sari@example.com" }
```

**202**, selalu:
```json
{ "success": true, "code": "verification_sent", "message": "If the account needs verification, a new email has been sent" }
```

Email hanya terkirim jika akun ada, aktif, belum terverifikasi, dan kiriman terakhir lebih dari 60 detik yang lalu.

---

## Login & sesi

### `POST /auth/login`

```json
{ "email": "sari@example.com", "password": "password-minimal-12" }
```

**200**, plus cookie `access_token` dan `refresh_token`:
```json
{
  "success": true,
  "code": "login_success",
  "message": "Login Success",
  "data": { "id": "uuid", "email": "sari@example.com", "name": "Sari", "role": "USER", "deletionCancelled": false }
}
```

`deletionCancelled: true` = akun sedang menunggu dihapus dan login ini membatalkannya ([33](33-hapus-akun-data-pribadi.md#membatalkan)). Sama untuk `POST /auth/google`.

| Error | Kode | Penyebab |
|---|---|---|
| 400 | `validation_failed` | Format email salah atau password kosong |
| 401 | `invalid_credentials` | Email tidak terdaftar, password salah, akun nonaktif, atau akun tanpa password |
| 403 | `email_not_verified` | Password benar, tapi email belum diverifikasi |

### `POST /auth/google`

```json
{ "credential": "<ID token dari Google Identity Services>" }
```

**200**, plus cookie sesi:
```json
{ "success": true, "code": "login_success", "data": { "id": "uuid", "email": "g@gmail.com", "name": "G", "role": "USER" } }
```

| Error | Kode |
|---|---|
| 400 | `validation_failed` |
| 401 | `invalid_google_token` |
| 401 | `google_email_not_verified` |
| 403 | `account_disabled` |
| 409 | `google_account_conflict` |

Detail: [07-login-google.md](07-login-google.md).

### `POST /auth/refresh`

Tanpa body. Membutuhkan cookie `refresh_token` (path `/api/v1/auth`).

**204**, plus cookie baru (access dan refresh, *rotation*).

| Error | Kode | Catatan |
|---|---|---|
| 401 | `invalid_session` | Tidak ada cookie, token tidak dikenal/dicabut/kedaluwarsa, atau user nonaktif. **Kedua cookie dihapus** |

### `POST /auth/logout`

Tanpa body, tidak butuh access token. Mencabut sesi perangkat ini (berdasarkan cookie refresh) dan menghapus cookie.

**204**, selalu.

### `POST /auth/logout-all`

Butuh login. Mencabut semua sesi user di semua perangkat dan menghapus cookie.

**204**

| Error | Kode |
|---|---|
| 401 | `unauthenticated` |

---

## Profil & akun

### `GET /auth/me`

**200**
```json
{
  "success": true,
  "data": {
    "id": "uuid", "email": "sari@example.com", "name": "Sari", "avatarUrl": null,
    "role": "USER", "emailVerified": true, "hasPassword": true, "providers": [],
    "createdAt": "2026-11-22T09:00:00.000Z"
  }
}
```

| Error | Kode |
|---|---|
| 401 | `unauthenticated` |
| 404 | `user_not_found` (praktis tidak terjadi, karena `requireAuth` sudah memeriksa) |

### `PATCH /auth/me`

```json
{ "name": "Sari Baru", "avatarUrl": "https://example.com/foto.png" }
```

Minimal satu field. `avatarUrl: null` menghapus avatar.

**200**, berisi profil terbaru (bentuknya sama dengan `GET /me`).

| Error | Kode |
|---|---|
| 400 | `validation_failed` (avatar bukan `https`, nama kosong, atau body tanpa field valid → `fields: {}`) |
| 401 | `unauthenticated` |

### `POST /auth/change-password`

```json
{ "currentPassword": "password-lama-123", "newPassword": "password-baru-12345" }
```

**200**, plus cookie sesi **baru** (perangkat lain ter-logout):
```json
{ "success": true, "message": "Password Changed Successfully" }
```

| Error | Kode | Penyebab |
|---|---|---|
| 400 | `validation_failed` | `newPassword` tidak memenuhi aturan, atau sama dengan password lama (`fields.newPassword: ["password_same_as_current"]`) |
| 400 | `wrong_password` | Password lama salah, atau akun belum punya password (`fields.currentPassword`) |
| 401 | `unauthenticated` | |

### `POST /auth/me/deletion`

Hapus akun (UU PDP). Minta kode dulu: `POST /auth/otp { "purpose": "ACCOUNT_DELETION" }`.

```json
{ "otpCode": "123456" }
```

**202**, `data` = `{ deletionRequestedAt, deletionScheduledAt }` (+30 hari), cookie sesi dihapus. Akun langsung tidak bisa dipakai; login lagi sebelum tanggal itu membatalkan.

| Error | Kode |
|---|---|
| 400 | `validation_failed`, `otp_invalid` |
| 403 | `cannot_delete_super_admin` |
| 409 | `account_has_business` (`fields.businesses`: usaha yang masih dimiliki) |

Detail: [33 · Hapus Akun & Data Pribadi](33-hapus-akun-data-pribadi.md).

### `POST /auth/forgot-password`

```json
{ "email": "sari@example.com" }
```

**202**, selalu:
```json
{ "success": true, "code": "reset_email_sent", "message": "If the email is registered, a password reset link has been sent" }
```

### `POST /auth/reset-password`

```json
{ "token": "<nilai token dari link email>", "newPassword": "password-baru-12345" }
```

**200**
```json
{ "success": true, "code": "password_reset", "message": "Password has been reset, please login" }
```

| Error | Kode |
|---|---|
| 400 | `validation_failed` |
| 400 | `invalid_reset_token` |

Efek samping: semua sesi dicabut, email terverifikasi, dan email notifikasi dikirim. Detail: [06-lupa-reset-password.md](06-lupa-reset-password.md).

---

## Admin (SUPER_ADMIN)

Semua endpoint di bawah ini: tanpa login → `401 unauthenticated`, role bukan `SUPER_ADMIN` → `403 forbidden`.

### `GET /admin/users?page=1&pageSize=20&search=budi`

**200**
```json
{
  "success": true,
  "data": [
    { "id": "uuid", "email": "budi@example.com", "name": "Budi", "avatarUrl": null,
      "role": "USER", "active": true, "emailVerifiedAt": "…", "createdAt": "…" }
  ],
  "meta": { "page": 1, "pageSize": 20, "total": 1, "totalPages": 1 }
}
```

| Error | Kode |
|---|---|
| 400 | `validation_failed` (`page` < 1, `pageSize` > 100, dan sebagainya) |

### `PATCH /admin/users/:id/status`

```json
{ "active": false, "reason": "Akun dipakai bersama" }
```

`reason` opsional (3–500 karakter), hanya masuk audit log. **200**, `data` = user terbaru (bentuknya sama dengan item di daftar).

| Error | Kode |
|---|---|
| 400 | `validation_failed` (`:id` bukan UUID, `active` bukan boolean, atau `reason` terlalu pendek/panjang) |
| 400 | `cannot_change_own_status` |
| 403 | `cannot_change_super_admin` |
| 404 | `user_not_found` |

Menonaktifkan user juga mencabut semua sesinya dan memutus koneksi realtime-nya. Tercatat di audit `user.deactivate` / `user.activate`. Detail: [08-otorisasi-admin.md](08-otorisasi-admin.md).

---

## Endpoint Qrave

Bagian ini hanya daftar. Body, query, bentuk respons, dan error per endpoint ada di dokumen domain yang ditautkan di kolom **Dokumen**. Semua path relatif terhadap `/api/v1`. Prefix mount diatur di `src/routes.ts`.

### Cara membaca kolom Akses

| Tulisan | Arti (middleware) |
|---|---|
| publik | Tanpa login |
| login | `requireAuth` saja |
| anggota business | `requireAuth` + `loadBusinessContext`. User harus `BusinessMember` (OWNER/ADMIN) dari business aktif. Bukan anggota → `404 not_found` |
| staf outlet | `requireAuth` + `loadOutletContext`. User harus OWNER/ADMIN business pemilik outlet, **atau** anggota outlet (role apa pun). Outlet/business nonaktif atau bukan anggota → `404 not_found` |
| OWNER, OWNER/ADMIN | `requireBusinessRole(...)`. Di route outlet, staf outlet yang bukan anggota business → `403 forbidden` |
| MANAGER, MANAGER/CASHIER, dan seterusnya | `requireOutletRole(...)`. OWNER/ADMIN business pemilik outlet **selalu lolos**. Role lain → `403 forbidden` |
| fitur `x` | `requireFeature("x")`: paket business harus punya fitur itu, kalau tidak → `403 plan_feature_unavailable` |
| SUPER_ADMIN | `requireAuth` + `requireRole(SUPER_ADMIN)` |
| `public` (limiter) | `publicLimiter`, 120 request / menit / IP |

ID di path (`:businessId`, `:outletId`) harus UUID. ID yang bukan UUID → `404 not_found`.

### Business & anggota

| Method | Path | Akses | Keterangan | Dokumen |
|---|---|---|---|---|
| POST | `/businesses` | login | Buat business baru. Pembuatnya jadi OWNER, paket awal FREE | [21](21-multi-tenant.md) |
| GET | `/businesses` | login | Daftar business tempat user jadi anggota business atau staf outlet, beserta outlet yang bisa diakses | [21](21-multi-tenant.md) |
| GET | `/businesses/:businessId` | anggota business | Detail business | [21](21-multi-tenant.md) |
| PATCH | `/businesses/:businessId` | OWNER/ADMIN | Ubah data business | [21](21-multi-tenant.md) |
| GET | `/businesses/:businessId/members` | OWNER/ADMIN | Daftar anggota business | [21](21-multi-tenant.md) |
| POST | `/businesses/:businessId/members` | OWNER | Tambah ADMIN business (email user terdaftar) | [21](21-multi-tenant.md) |
| DELETE | `/businesses/:businessId/members/:memberId` | OWNER | Hapus anggota business (OWNER tidak bisa dihapus) | [21](21-multi-tenant.md) |
| GET | `/businesses/:businessId/outlets` | OWNER/ADMIN | Daftar outlet | [21](21-multi-tenant.md) |
| POST | `/businesses/:businessId/outlets` | OWNER/ADMIN | Buat outlet (dibatasi kuota paket) | [21](21-multi-tenant.md) |
| PATCH | `/businesses/:businessId/outlets/:outletId/status` | OWNER/ADMIN | Aktifkan / nonaktifkan outlet | [21](21-multi-tenant.md) |
| GET | `/businesses/:businessId/close-check` | OWNER | Syarat tutup usaha (saldo, penarikan, shift, pembayaran menunggu) | [33](33-hapus-akun-data-pribadi.md#tutup-usaha) |
| POST | `/businesses/:businessId/close` | OWNER | Tutup usaha permanen (`confirmName` + `otpCode`) | [33](33-hapus-akun-data-pribadi.md#tutup-usaha) |
| GET | `/businesses/:businessId/piti/sub-merchants` | OWNER | Daftar pengajuan sub-merchant Piti |
| POST | `/businesses/:businessId/piti/sub-merchants` | OWNER | Buat mitra Piti (`Idempotency-Key` wajib; `consent: true`) |
| GET | `/businesses/:businessId/piti/sub-merchants/:subMerchantId` | OWNER | Sinkronkan dan lihat status verifikasi Piti |
| GET | `/businesses/:businessId/piti/sub-merchants/:subMerchantId/verification` | OWNER | Lihat kelengkapan verifikasi Piti (`missing`, `steps`, `documents`, `payoutAccount`, `reviewNote`) |
| PATCH | `/businesses/:businessId/piti/sub-merchants/:subMerchantId/verification` | OWNER | Kirim/perbarui data verifikasi ke Piti |
| PUT | `/businesses/:businessId/piti/sub-merchants/:subMerchantId/payout-account` | OWNER | Kirim rekening pencairan ke Piti |
| POST | `/businesses/:businessId/piti/sub-merchants/:subMerchantId/documents` | OWNER | Upload dokumen verifikasi (multipart: file `file` + teks `kind`; 5 MB, `akta` 15 MB) |
| POST | `/businesses/:businessId/piti/sub-merchants/:subMerchantId/verification/selfie-link` | OWNER | Kirim tautan kamera swafoto ke email pemilik mitra perorangan (`email` wajib) |
| POST | `/businesses/:businessId/piti/sub-merchants/:subMerchantId/submit` | OWNER | Ajukan verifikasi ke Piti (`consent: true`) |
| POST | `/businesses/:businessId/piti/sub-merchants/:subMerchantId/agreement/sign-link` | OWNER | Kirim ulang tautan tanda tangan PKS mitra (`name`, `email` opsional) |

### Outlet, anggota outlet & charge setting

| Method | Path | Akses | Keterangan | Dokumen |
|---|---|---|---|---|
| GET | `/outlets/:outletId` | staf outlet | Detail outlet | [21](21-multi-tenant.md) |
| PATCH | `/outlets/:outletId` | OWNER/ADMIN | Ubah data outlet | [21](21-multi-tenant.md) |
| GET | `/outlets/:outletId/members` | MANAGER | Daftar staf outlet | [21](21-multi-tenant.md) |
| POST | `/outlets/:outletId/members` | MANAGER | Tambah staf. Email belum terdaftar → akun dibuat dan link "buat password" dikirim | [21](21-multi-tenant.md) |
| POST | `/outlets/:outletId/members/:memberId/resend-setup` | MANAGER | Kirim ulang link "buat password" (cooldown 60 detik) | [21](21-multi-tenant.md) |
| PATCH | `/outlets/:outletId/members/:memberId` | MANAGER | Ubah role staf | [21](21-multi-tenant.md) |
| DELETE | `/outlets/:outletId/members/:memberId` | MANAGER | Hapus staf dari outlet | [21](21-multi-tenant.md) |
| GET | `/outlets/:outletId/charge-setting` | staf outlet | Pajak & service charge yang berlaku | [21](21-multi-tenant.md) |
| PUT | `/outlets/:outletId/charge-setting` | MANAGER | Ganti pajak & service charge | [21](21-multi-tenant.md) |
| GET | `/outlets/:outletId/receipt-setting` | staf outlet | Pengaturan struk (header, footer, lebar kertas, NPWP) | [31](31-struk-cetak.md) |
| PUT | `/outlets/:outletId/receipt-setting` | MANAGER | Ganti pengaturan struk | [31](31-struk-cetak.md) |
| POST | `/outlets/:outletId/receipt-setting/preview` | MANAGER | Pratinjau struk dari isi form, tanpa menyimpan | [31](31-struk-cetak.md#pratinjau-pengaturan) |

Mengelola staf ber-role MANAGER (tambah, ubah, hapus, kirim ulang) hanya boleh oleh OWNER/ADMIN business. MANAGER outlet yang mencobanya → `403 forbidden`.

### Katalog (business)

Semua: OWNER/ADMIN business.

| Method | Path | Akses | Keterangan | Dokumen |
|---|---|---|---|---|
| GET | `/businesses/:businessId/categories` | OWNER/ADMIN | Daftar kategori | [23](23-katalog-menu.md) |
| POST | `/businesses/:businessId/categories` | OWNER/ADMIN | Buat kategori | [23](23-katalog-menu.md) |
| PATCH | `/businesses/:businessId/categories/:categoryId` | OWNER/ADMIN | Ubah kategori | [23](23-katalog-menu.md) |
| GET | `/businesses/:businessId/products` | OWNER/ADMIN | Daftar produk master | [23](23-katalog-menu.md) |
| POST | `/businesses/:businessId/products` | OWNER/ADMIN | Buat produk | [23](23-katalog-menu.md) |
| GET | `/businesses/:businessId/products/:productId` | OWNER/ADMIN | Detail produk | [23](23-katalog-menu.md) |
| PATCH | `/businesses/:businessId/products/:productId` | OWNER/ADMIN | Ubah produk | [23](23-katalog-menu.md) |
| PUT | `/businesses/:businessId/products/:productId/image` | OWNER/ADMIN | Upload foto produk (multipart, field `image`, maks 5 MB) | [23](23-katalog-menu.md#foto-produk) |
| DELETE | `/businesses/:businessId/products/:productId/image` | OWNER/ADMIN | Hapus foto produk | [23](23-katalog-menu.md#foto-produk) |
| PUT | `/businesses/:businessId/products/:productId/modifier-groups` | OWNER/ADMIN | Ganti daftar modifier group yang terpasang di produk | [23](23-katalog-menu.md) |
| POST | `/businesses/:businessId/products/:productId/variants` | OWNER/ADMIN | Tambah varian | [23](23-katalog-menu.md) |
| PATCH | `/businesses/:businessId/products/:productId/variants/:variantId` | OWNER/ADMIN | Ubah varian | [23](23-katalog-menu.md) |
| GET | `/businesses/:businessId/modifier-groups` | OWNER/ADMIN | Daftar modifier group | [23](23-katalog-menu.md) |
| POST | `/businesses/:businessId/modifier-groups` | OWNER/ADMIN | Buat modifier group | [23](23-katalog-menu.md) |
| PATCH | `/businesses/:businessId/modifier-groups/:groupId` | OWNER/ADMIN | Ubah modifier group | [23](23-katalog-menu.md) |
| POST | `/businesses/:businessId/modifier-groups/:groupId/options` | OWNER/ADMIN | Tambah opsi modifier | [23](23-katalog-menu.md) |
| PATCH | `/businesses/:businessId/modifier-groups/:groupId/options/:optionId` | OWNER/ADMIN | Ubah opsi modifier | [23](23-katalog-menu.md) |

### Harga, menu & habis (outlet)

| Method | Path | Akses | Keterangan | Dokumen |
|---|---|---|---|---|
| GET | `/outlets/:outletId/menu` | staf outlet | Menu yang bisa dijual di outlet (POS) | [23](23-katalog-menu.md) |
| GET | `/outlets/:outletId/products` | MANAGER | Produk beserta harga & status di outlet | [23](23-katalog-menu.md) |
| PUT | `/outlets/:outletId/products/:productId/price` | MANAGER | Atur harga & aktif produk di outlet | [23](23-katalog-menu.md) |
| PUT | `/outlets/:outletId/variants/:variantId/price` | MANAGER | Atur harga & aktif varian di outlet | [23](23-katalog-menu.md) |
| PUT | `/outlets/:outletId/products/:productId/sold-out` | MANAGER/CASHIER/KITCHEN_STAFF | Tandai produk habis hari ini / tersedia lagi | [23](23-katalog-menu.md) |
| PUT | `/outlets/:outletId/variants/:variantId/sold-out` | MANAGER/CASHIER/KITCHEN_STAFF | Tandai varian habis hari ini / tersedia lagi | [23](23-katalog-menu.md) |
| GET | `/outlets/:outletId/stock` | MANAGER/CASHIER/KITCHEN_STAFF | Daftar sisa stok (`?tracked=true\|false`, `?low=true` khusus Pro) | [37](37-stok.md) |
| PUT | `/outlets/:outletId/stock/tracking` | MANAGER | Mulai / berhenti melacak stok produk atau varian | [37](37-stok.md) |
| PUT | `/outlets/:outletId/stock/threshold` | MANAGER, Pro | Atur batas stok menipis | [37](37-stok.md) |
| GET | `/outlets/:outletId/stock/movements` | MANAGER | Riwayat stok (`page`, `pageSize`, `productId`, `variantId`, `type`) | [37](37-stok.md) |
| POST | `/outlets/:outletId/stock/movements` | MANAGER | Barang masuk, terbuang, atau koreksi (`Idempotency-Key` didukung) | [37](37-stok.md) |

### Meja & QR

| Method | Path | Akses | Keterangan | Dokumen |
|---|---|---|---|---|
| GET | `/outlets/:outletId/tables` | staf outlet | Daftar meja | [24](24-order-kasir-dapur.md) |
| POST | `/outlets/:outletId/tables` | MANAGER | Buat meja (QR token dibuat otomatis) | [24](24-order-kasir-dapur.md) |
| PATCH | `/outlets/:outletId/tables/:tableId` | MANAGER | Ubah meja | [24](24-order-kasir-dapur.md) |
| POST | `/outlets/:outletId/tables/:tableId/rotate-qr` | MANAGER | Ganti QR token (QR lama tidak berlaku) | [24](24-order-kasir-dapur.md) |

### Publik (QR pelanggan)

Tanpa login, semua memakai `publicLimiter`. QR tidak valid, meja/outlet/business nonaktif, atau paket tanpa fitur `qrOrdering` → `404 not_found`.

| Method | Path | Akses | Keterangan | Dokumen |
|---|---|---|---|---|
| GET | `/public/tables/:qrToken` | publik, limiter `public` | Info meja, outlet, dan menu untuk pelanggan | [24](24-order-kasir-dapur.md) |
| POST | `/public/tables/:qrToken/orders` | publik, limiter `public` | Pelanggan membuat order (status `PENDING_PAYMENT`) | [24](24-order-kasir-dapur.md) |
| GET | `/public/tables/:qrToken/orders/:orderId` | publik, limiter `public` | Status order pelanggan | [24](24-order-kasir-dapur.md) |
| POST | `/public/tables/:qrToken/orders/:orderId/pay` | publik, limiter `public`, fitur `onlinePayment` | Mulai / lanjutkan pembayaran online (Snap). Fitur dicek di service | [25](25-pembayaran-gateway.md) |
| GET | `/public/tables/:qrToken/orders/:orderId/payment` | publik, limiter `public` | Status pembayaran online (dipoll setelah popup ditutup) | [25](25-pembayaran-gateway.md) |

### Order

| Method | Path | Akses | Keterangan | Dokumen |
|---|---|---|---|---|
| GET | `/outlets/:outletId/orders` | staf outlet | Daftar order | [24](24-order-kasir-dapur.md) |
| GET | `/outlets/:outletId/orders/:orderId` | staf outlet | Detail order | [24](24-order-kasir-dapur.md) |
| POST | `/outlets/:outletId/orders` | MANAGER/CASHIER | Order dari POS (langsung `PLACED`, bayar belakangan) | [24](24-order-kasir-dapur.md) |
| POST | `/outlets/:outletId/orders/:orderId/cancel` | MANAGER/CASHIER | Batalkan order. Order yang sedang dimasak hanya boleh dibatalkan manager | [24](24-order-kasir-dapur.md) |
| POST | `/outlets/:outletId/orders/:orderId/items` | MANAGER/CASHIER | Tambah item ke order yang belum dibayar (open bill). Mendukung `Idempotency-Key` | [24](24-order-kasir-dapur.md) |
| PUT | `/outlets/:outletId/orders/:orderId/discount` | MANAGER | Diskon manual (persen / nominal) untuk order yang belum dibayar | [24](24-order-kasir-dapur.md) |
| DELETE | `/outlets/:outletId/orders/:orderId/discount` | MANAGER | Hapus diskon | [24](24-order-kasir-dapur.md) |
| GET | `/outlets/:outletId/shifts/current` | MANAGER/CASHIER | Shift kasir yang sedang buka (kasir: hitung buta) | [32](32-shift-kasir.md) |
| POST | `/outlets/:outletId/shifts` | MANAGER/CASHIER | Buka shift (modal awal) | [32](32-shift-kasir.md) |
| POST | `/outlets/:outletId/shifts/current/movements` | MANAGER/CASHIER | Kas masuk / keluar | [32](32-shift-kasir.md) |
| POST | `/outlets/:outletId/shifts/current/close` | MANAGER/CASHIER | Tutup shift (hitung uang, selisih) | [32](32-shift-kasir.md) |
| GET | `/outlets/:outletId/shifts` | MANAGER | Riwayat shift | [32](32-shift-kasir.md) |
| GET | `/outlets/:outletId/shifts/:shiftId` | MANAGER | Detail & rekap shift | [32](32-shift-kasir.md) |
| POST | `/outlets/:outletId/orders/:orderId/void-items` | MANAGER/CASHIER | Hapus item dari order yang belum dibayar, total dihitung ulang | [24](24-order-kasir-dapur.md) |
| POST | `/outlets/:outletId/orders/:orderId/receipt` | MANAGER/CASHIER | Data struk (lunas, dihitung; ke-2 dst. = salinan) atau tagihan (belum dibayar) | [31](31-struk-cetak.md) |
| GET | `/outlets/:outletId/orders/:orderId/kitchen-slip` | staf outlet | Slip dapur tanpa harga | [31](31-struk-cetak.md) |
| PATCH | `/outlets/:outletId/orders/:orderId/status` | staf outlet | Ubah status order (masak → siap → disajikan → selesai) | [24](24-order-kasir-dapur.md) |

### Pembayaran & refund

| Method | Path | Akses | Keterangan | Dokumen |
|---|---|---|---|---|
| POST | `/outlets/:outletId/orders/:orderId/payments` | MANAGER/CASHIER | Catat pembayaran manual di kasir (tunai, dan lain-lain) | [25](25-pembayaran-gateway.md) |
| POST | `/outlets/:outletId/orders/:orderId/cash-refunds` | MANAGER | Refund tunai untuk item yang batal setelah order lunas | [25](25-pembayaran-gateway.md) |
| POST | `/outlets/:outletId/payments/:paymentId/refund` | MANAGER | Refund penuh pembayaran manual | [25](25-pembayaran-gateway.md) |

Pembayaran online pelanggan ada di bagian [Publik](#publik-qr-pelanggan).

### Dapur

Semua butuh fitur `kds` (paket FREE tidak punya).

| Method | Path | Akses | Keterangan | Dokumen |
|---|---|---|---|---|
| GET | `/outlets/:outletId/kitchen/tickets` | staf outlet, fitur `kds` | Daftar tiket dapur | [24](24-order-kasir-dapur.md) |
| PATCH | `/outlets/:outletId/kitchen/tickets/:ticketId` | MANAGER/KITCHEN_STAFF, fitur `kds` | Ubah status semua item di tiket | [24](24-order-kasir-dapur.md) |
| PATCH | `/outlets/:outletId/kitchen/tickets/:ticketId/items/:itemId` | MANAGER/KITCHEN_STAFF, fitur `kds` | Ubah status satu item tiket | [24](24-order-kasir-dapur.md) |
| POST | `/outlets/:outletId/kitchen/tickets/:ticketId/items/:itemId/unavailable` | MANAGER/KITCHEN_STAFF, fitur `kds` | Item tidak bisa dibuat (bahan habis), produk/varian otomatis ditandai habis | [24](24-order-kasir-dapur.md) |

### Langganan / billing

| Method | Path | Akses | Keterangan | Dokumen |
|---|---|---|---|---|
| GET | `/plans` | publik | Daftar paket & harga (halaman harga) | [22](22-paket-langganan.md) |
| POST | `/businesses/:businessId/subscription/checkout` | OWNER | Mulai bayar paket lewat gateway | [22](22-paket-langganan.md) |
| GET | `/businesses/:businessId/subscription/payments/:paymentId` | OWNER/ADMIN | Status pembayaran langganan (+ `invoice` setelah lunas) | [22](22-paket-langganan.md) |
| GET | `/businesses/:businessId/subscription/invoices` | OWNER/ADMIN | Daftar invoice langganan (`page`, `pageSize`) | [22](22-paket-langganan.md#invoice-langganan) |
| GET | `/businesses/:businessId/subscription/invoices/:invoiceId` | OWNER/ADMIN | Detail invoice | [22](22-paket-langganan.md#invoice-langganan) |

### Webhook

Di-mount **sebelum** `requireCsrfHeader`, jadi tidak butuh header `X-Requested-With`. Tanpa login. Keamanan dari signature, lalu status dicek ulang ke API gateway.

| Method | Path | Akses | Keterangan | Dokumen |
|---|---|---|---|---|
| POST | `/webhooks/midtrans` | publik (signature) | Notifikasi pembayaran dari Midtrans (order dan langganan) | [25](25-pembayaran-gateway.md) |
| POST | `/webhooks/doku` | publik (signature) | Notifikasi pembayaran dari DOKU (order dan langganan) | [25](25-pembayaran-gateway.md) |
| POST | `/webhooks/piti` | publik (signature) | Event pembayaran & refund dari Piti (order dan langganan) | [25](25-pembayaran-gateway.md#webhook-piti) |
| POST | `/webhooks/fake` | publik | Gateway tiruan khusus load test. Tanpa `LOAD_TEST=true` → 503 | [34](34-load-test.md) |

### Saldo

| Method | Path | Akses | Keterangan | Dokumen |
|---|---|---|---|---|
| GET | `/outlets/:outletId/balance` | MANAGER | Saldo tersedia, saldo pending, dan utang refund | [26](26-saldo-penarikan.md) |
| GET | `/outlets/:outletId/balance/transactions` | MANAGER | Riwayat ledger saldo | [26](26-saldo-penarikan.md) |

### Rekening

| Method | Path | Akses | Keterangan | Dokumen |
|---|---|---|---|---|
| GET | `/outlets/:outletId/bank-account` | MANAGER | Rekening pencairan (nomor ter-mask) | [26](26-saldo-penarikan.md) |
| PUT | `/outlets/:outletId/bank-account` | OWNER + kode OTP `BANK_ACCOUNT` | Tambah / ganti rekening, menunggu verifikasi super admin | [26](26-saldo-penarikan.md) |

### Penarikan

| Method | Path | Akses | Keterangan | Dokumen |
|---|---|---|---|---|
| GET | `/outlets/:outletId/withdrawals` | MANAGER | Riwayat penarikan outlet | [26](26-saldo-penarikan.md) |
| POST | `/outlets/:outletId/withdrawals` | OWNER + kode OTP `WITHDRAWAL` | Ajukan penarikan saldo | [26](26-saldo-penarikan.md) |

### OTP

| Method | Path | Akses | Keterangan | Dokumen |
|---|---|---|---|---|
| POST | `/auth/otp` | login, limiter `email` | Kirim kode 6 digit ke email user (`purpose`: `WITHDRAWAL` / `BANK_ACCOUNT` / `ACCOUNT_DELETION` / `BUSINESS_CLOSE`). Sukses 204 | [26](26-saldo-penarikan.md), [33](33-hapus-akun-data-pribadi.md) |

### Laporan

| Method | Path | Akses | Keterangan | Dokumen |
|---|---|---|---|---|
| GET | `/outlets/:outletId/reports/summary` | MANAGER | Ringkasan penjualan | [27](27-laporan.md) |
| GET | `/outlets/:outletId/reports/daily` | MANAGER | Penjualan per hari | [27](27-laporan.md) |
| GET | `/outlets/:outletId/reports/top-products` | MANAGER | Produk terlaris | [27](27-laporan.md) |
| GET | `/outlets/:outletId/reports/hourly` | MANAGER, fitur `advancedReports` | Penjualan per jam | [27](27-laporan.md) |
| GET | `/outlets/:outletId/reports/categories` | MANAGER, fitur `advancedReports` | Penjualan per kategori | [27](27-laporan.md) |
| GET | `/outlets/:outletId/reports/orders.csv` | MANAGER, fitur `advancedReports` | Ekspor order ke CSV | [27](27-laporan.md) |
| GET | `/outlets/:outletId/reports/stock` | MANAGER, Pro | Laporan mutasi stok | [37](37-stok.md#laporan-mutasi-stok-pro) |
| GET | `/outlets/:outletId/reports/stock.csv` | MANAGER, Pro | Ekspor CSV mutasi stok | [37](37-stok.md#laporan-mutasi-stok-pro) |
| GET | `/businesses/:businessId/reports/outlets` | OWNER/ADMIN, fitur `advancedReports` | Perbandingan antar outlet | [27](27-laporan.md) |

### Super admin

Semua: SUPER_ADMIN (`/admin` memasang `requireAuth` + `requireRole(SUPER_ADMIN)` untuk seluruh router). `GET /admin/users` dan `PATCH /admin/users/:id/status` dijelaskan di bagian [Admin](#admin-super_admin).

| Method | Path | Akses | Keterangan | Dokumen |
|---|---|---|---|---|
| GET | `/admin/dashboard` | SUPER_ADMIN | Ringkasan angka platform | [28](28-panel-super-admin.md) |
| GET | `/admin/businesses` | SUPER_ADMIN | Daftar business | [28](28-panel-super-admin.md) |
| GET | `/admin/businesses/:id` | SUPER_ADMIN | Detail business beserta paket yang berlaku | [28](28-panel-super-admin.md) |
| POST | `/admin/businesses/:id/suspend` | SUPER_ADMIN | Suspend business (alasan wajib) | [28](28-panel-super-admin.md#suspend-business) |
| POST | `/admin/businesses/:id/unsuspend` | SUPER_ADMIN | Aktifkan kembali business yang disuspend | [28](28-panel-super-admin.md#suspend-business) |
| POST | `/admin/businesses/:id/subscription` | SUPER_ADMIN | Aktifkan paket manual: `mode` `PAID` (catat pembayaran, invoice terbit) atau `COMPLIMENTARY` (alasan wajib) | [22](22-paket-langganan.md#aktivasi-manual-oleh-super-admin) |
| GET | `/admin/businesses/:id/invoices` | SUPER_ADMIN | Daftar invoice langganan satu business | [22](22-paket-langganan.md#invoice-langganan) |
| GET | `/admin/invoices/:id` | SUPER_ADMIN | Detail invoice langganan | [22](22-paket-langganan.md#invoice-langganan) |
| GET | `/admin/payments/needs-refund` | SUPER_ADMIN | Antrean pembayaran online yang perlu dikembalikan | [28](28-panel-super-admin.md) |
| POST | `/admin/payments/:id/mark-refunded` | SUPER_ADMIN | Tandai pembayaran sudah dikembalikan | [28](28-panel-super-admin.md) |
| GET | `/admin/audit-logs` | SUPER_ADMIN | Penampil audit log | [28](28-panel-super-admin.md) |
| POST | `/admin/balances/settle` | SUPER_ADMIN | Jalankan job settlement saldo sekarang | [30](30-job-terjadwal.md) |
| POST | `/admin/subscriptions/run-jobs` | SUPER_ADMIN | Jalankan job siklus langganan sekarang | [30](30-job-terjadwal.md) |
| GET | `/admin/bank-accounts` | SUPER_ADMIN | Daftar rekening (untuk verifikasi) | [26](26-saldo-penarikan.md) |
| POST | `/admin/bank-accounts/:id/verify` | SUPER_ADMIN | Verifikasi rekening | [26](26-saldo-penarikan.md) |
| POST | `/admin/bank-accounts/:id/reject` | SUPER_ADMIN | Tolak rekening dengan alasan | [26](26-saldo-penarikan.md) |
| GET | `/admin/withdrawals` | SUPER_ADMIN | Daftar penarikan | [26](26-saldo-penarikan.md) |
| POST | `/admin/withdrawals/:id/process` | SUPER_ADMIN | Tandai penarikan sedang diproses | [26](26-saldo-penarikan.md) |
| POST | `/admin/withdrawals/:id/complete` | SUPER_ADMIN | Tandai sudah ditransfer (dengan referensi transfer) | [26](26-saldo-penarikan.md) |
| POST | `/admin/withdrawals/:id/reject` | SUPER_ADMIN | Tolak penarikan, saldo dikembalikan | [26](26-saldo-penarikan.md) |
| POST | `/admin/withdrawals/:id/fail` | SUPER_ADMIN | Tandai transfer gagal, saldo dikembalikan | [26](26-saldo-penarikan.md) |

Update realtime (Socket.IO) bukan endpoint REST, lihat [29-realtime.md](29-realtime.md).

---

## Contoh dengan curl

```bash
# Login (simpan cookie ke file)
curl -i -c cookies.txt -X POST http://localhost:4000/api/v1/auth/login \
  -H "Content-Type: application/json" -H "X-Requested-With: XMLHttpRequest" \
  -d '{"email":"admin@example.com","password":"password-minimal-12"}'

# Profil (kirim cookie)
curl -b cookies.txt http://localhost:4000/api/v1/auth/me

# Refresh
curl -i -b cookies.txt -c cookies.txt -X POST http://localhost:4000/api/v1/auth/refresh \
  -H "X-Requested-With: XMLHttpRequest"

# Memakai Bearer token
curl http://localhost:4000/api/v1/auth/me -H "Authorization: Bearer <access_token>"
```
