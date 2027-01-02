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
| `POST /outlets/:outletId/stock/movements` | Per outlet |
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

## Bentuk body & respons

Di setiap kelompok endpoint ada tabel yang menyebut tipe body, query, dan `data`, lalu definisi tipenya dalam TypeScript. Tipe itu bisa disalin langsung ke frontend. Tipe yang dipakai di beberapa kelompok ada di bagian ini.

**Aturan yang berlaku di semua tipe:**

- **Uang dan persen:** di **respons** berupa string desimal (`"25000"`, `"10.5"`), di **body** berupa number (`25000`). Jangan menjumlahkan string-nya langsung, ubah dulu dengan `Number()` atau pustaka desimal.
- **Tanggal:** string ISO 8601 UTC (`"2026-12-01T03:00:00.000Z"`). Untuk `from`/`to` bertipe `IsoDateTime`, sertakan zona waktu. Tanda `+` di URL harus di-encode menjadi `%2B`.
- **`| null` dan `?`:** field respons dengan `| null` selalu ada tetapi bisa kosong. Tanda `?` berarti field boleh tidak ada.
- **Komentar di tipe body** adalah aturan validasinya. Teks di-trim dulu sebelum panjangnya dihitung.
- **Nilai query** selalu dikirim sebagai teks di URL. Hilangkan parameter yang kosong, jangan kirim `?search=`.

### Pembungkus respons

```ts
type IsoDateTime = string; // ISO 8601, mis. "2026-12-01T03:00:00.000Z"
type DecimalString = string; // angka desimal sebagai teks, mis. "25000" atau "10.5"

// Kolom `data` di tabel = T. Bertanda "+ meta" = ApiPage.
interface ApiSuccess<T> {
  success: true;
  data: T;
  code?: string;
  message?: string;
}

interface ApiPage<T> {
  success: true;
  data: T[];
  meta: { page: number; pageSize: number; total: number; totalPages: number };
}

interface ApiError {
  error: {
    code: string;
    message: string;
    fields?: Record<string, unknown>; // umumnya string[] per field
  };
}

interface PaginationQuery {
  page?: number; // bilangan bulat, min 1, default 1
  pageSize?: number; // bilangan bulat, 1–100, default 20
}
```

Status 204 tidak punya body, jadi jangan panggil `res.json()`.

### Enum

```ts
type OrderStatus =
  | "PENDING_PAYMENT"
  | "PLACED"
  | "IN_PREPARATION"
  | "READY"
  | "SERVED"
  | "COMPLETED"
  | "CANCELLED";
type OrderType = "DINE_IN" | "TAKEAWAY";
type OrderSource = "QR" | "POS";
type PaymentStatus = "PENDING" | "PAID" | "FAILED" | "EXPIRED" | "REFUNDED" | "CANCELLED";
type PaymentMethod =
  | "CASH"
  | "QRIS"
  | "VIRTUAL_ACCOUNT"
  | "E_WALLET"
  | "DEBIT_CARD"
  | "CREDIT_CARD"
  | "BANK_TRANSFER"
  | "OTHER";
type KitchenStatus = "PENDING" | "IN_PROGRESS" | "READY" | "CANCELLED";
type ChargeMode = "NONE" | "INCLUDED" | "ADDED";
type DiscountType = "PERCENT" | "AMOUNT";
type OutletRole = "MANAGER" | "CASHIER" | "KITCHEN_STAFF";
type BusinessRole = "OWNER" | "ADMIN";
type UserRole = "USER" | "SUPER_ADMIN";
type SubscriptionStatus = "PENDING" | "ACTIVE" | "PAST_DUE" | "EXPIRED" | "CANCELLED";
type SubscriptionPaymentStatus = "PENDING" | "PAID" | "FAILED" | "EXPIRED" | "REFUNDED";
type BillingInterval = "MONTHLY" | "YEARLY";
type BankAccountStatus = "PENDING_VERIFICATION" | "VERIFIED" | "REJECTED" | "INACTIVE";
type WithdrawalStatus = "PENDING" | "PROCESSING" | "COMPLETED" | "REJECTED" | "FAILED";
type BalanceTransactionType =
  | "PAYMENT_CREDIT"
  | "REFUND_DEBIT"
  | "WITHDRAWAL_DEBIT"
  | "WITHDRAWAL_REVERSAL"
  | "ADJUSTMENT";
type BalanceTransactionStatus = "PENDING" | "COMPLETED" | "FAILED" | "REVERSED";
type StockMovementType = "SALE" | "RETURN" | "RESTOCK" | "WASTE" | "CORRECTION";
type ShiftStatus = "OPEN" | "CLOSED";
type CashMovementType = "CASH_IN" | "CASH_OUT";
```

### Tipe bersama

```ts
interface Ref {
  id: string;
  name: string;
}

interface PlanRef {
  code: string;
  name: string;
}

interface Entitlement {
  subscriptionId: string | null;
  status: SubscriptionStatus | null;
  currentPeriodEnd: IsoDateTime | null;
  graceEndsAt: IsoDateTime | null;
  plan: PlanRef;
  limits: { maxOutlets: number | null; maxUsers: number | null };
  features: PlanFeatures;
}

interface PlanFeatures {
  qrOrdering: boolean;
  onlinePayment: boolean;
  kds: boolean;
  advancedReports: boolean;
}

interface Outlet {
  id: string;
  businessId: string;
  name: string;
  code: string;
  phone: string | null;
  address: string | null;
  timezone: string;
  active: boolean;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

interface ProductImage {
  small: string;
  large: string;
}

interface Menu {
  categories: MenuCategory[];
}

interface MenuCategory {
  id: string | null; // null = tanpa kategori
  name: string;
  description: string | null;
  products: MenuProduct[];
}

interface MenuProduct {
  id: string;
  name: string;
  description: string | null;
  image: ProductImage | null;
  categoryId: string | null;
  price: DecimalString | null; // null = produk bervarian, lihat variants
  soldOut: boolean;
  stock?: number | null; // null = stok tidak dilacak; tidak ada di menu publik
  variants: {
    id: string;
    name: string;
    price: DecimalString;
    soldOut: boolean;
    stock?: number | null;
  }[];
  modifierGroups: {
    id: string;
    name: string;
    minSelection: number;
    maxSelection: number;
    required: boolean;
    options: { id: string; name: string; priceAdjustment: DecimalString }[];
  }[];
}

interface OrderPayment {
  id: string;
  method: PaymentMethod;
  status: PaymentStatus;
  amount: DecimalString;
  paidAt: IsoDateTime | null;
  provider: string | null;
}

interface OrderItem {
  id: string;
  orderId: string;
  productId: string | null;
  variantId: string | null;
  productName: string;
  variantName: string | null;
  quantity: number;
  unitPrice: DecimalString;
  subtotal: DecimalString;
  notes: string | null;
  unavailableAt: IsoDateTime | null; // dapur menandai tidak bisa dibuat
  voidedAt: IsoDateTime | null; // item sudah dihapus / direfund
  cashRefundId: string | null;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
  modifiers: OrderItemModifier[];
}

interface OrderItemModifier {
  id: string;
  orderItemId: string;
  modifierOptionId: string | null;
  name: string;
  priceAdjustment: DecimalString;
  quantity: number;
  createdAt: IsoDateTime;
}

interface InvoiceRef {
  id: string;
  number: string;
}

interface InvoiceListItem {
  id: string;
  number: string;
  issuedAt: IsoDateTime;
  planCode: string;
  planName: string;
  interval: BillingInterval;
  periodStart: IsoDateTime | null;
  periodEnd: IsoDateTime | null;
  total: DecimalString;
  currency: string;
  status: SubscriptionPaymentStatus;
}

interface Invoice {
  id: string;
  number: string;
  status: SubscriptionPaymentStatus;
  issuedAt: IsoDateTime;
  issuer: { name: string; address: string | null; taxId: string | null } | null; // null = penerbit belum diatur di env
  billedTo: { name: string; address: string | null; email: string | null };
  item: {
    planCode: string;
    planName: string;
    interval: BillingInterval;
    periodStart: IsoDateTime | null;
    periodEnd: IsoDateTime | null;
  };
  subtotal: DecimalString;
  discountAmount: DecimalString;
  taxAmount: DecimalString;
  total: DecimalString;
  currency: string;
  payment: {
    id: string;
    provider: string;
    method: string | null;
    reference: string | null;
    paidAt: IsoDateTime;
  };
}

interface Order {
  id: string;
  outletId: string;
  tableId: string | null;
  createdById: string | null;
  orderNumber: string;
  orderType: OrderType;
  source: OrderSource;
  customerName: string | null;
  notes: string | null;
  status: OrderStatus;
  subtotal: DecimalString;
  taxMode: ChargeMode;
  taxName: string | null;
  taxRate: DecimalString;
  taxAmount: DecimalString;
  serviceChargeMode: ChargeMode;
  serviceChargeName: string | null;
  serviceChargeRate: DecimalString;
  serviceChargeAmount: DecimalString;
  discountAmount: DecimalString;
  discountType: DiscountType | null;
  discountRate: DecimalString | null;
  discountReason: string | null;
  discountedById: string | null;
  total: DecimalString;
  refundedAmount: DecimalString;
  receiptPrintCount: number; // berapa kali struk lunas dicetak
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
  table: Ref | null;
  createdBy: Ref | null;
  items: OrderItem[];
  payments: OrderPayment[]; // percobaan pembayaran, termasuk yang gagal
}

interface ListWithdrawalsQuery extends PaginationQuery {
  status?: WithdrawalStatus;
  from?: IsoDateTime;
  to?: IsoDateTime;
}

interface OrderItemInput {
  productId: string; // UUID
  variantId?: string; // wajib untuk produk bervarian
  quantity: number; // bilangan bulat, 1–99
  notes?: string; // 1–500 karakter
  modifierOptionIds?: string[]; // maks 20, tidak boleh dobel, default []
}
```

### Contoh skema form (Zod)

Komentar validasi bisa diterjemahkan langsung. Contoh untuk `CreateOutletInput`:

```ts
const createOutletSchema = z.object({
  name: z.string().trim().min(2).max(100),
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,20}$/),
  phone: z.string().trim().min(1).max(30).optional(),
  address: z.string().trim().min(1).max(500).optional(),
  timezone: z.string().optional(),
});
```

Input kosong dari form (`""`) harus dijadikan `undefined` untuk field opsional, atau `null` di endpoint ubah data yang menerima `null`.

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
{ "success": true, "code": "login_success",
  "data": { "id": "uuid", "email": "g@gmail.com", "name": "G", "role": "USER", "deletionCancelled": false } }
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
      "role": "USER", "active": true, "emailVerifiedAt": "…",
      "deletionScheduledAt": null, "deletedAt": null, "createdAt": "…" }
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

### Body & respons: auth, profil & admin user

| Endpoint | Body / query | Sukses | `data` |
|---|---|---|---|
| `POST /auth/login` | `LoginInput` | 200 | `SessionUser`, `code: "login_success"` |
| `POST /auth/refresh` | – | 204 | tanpa body |
| `POST /auth/logout` | – | 204 | tanpa body |
| `POST /auth/logout-all` | – | 204 | tanpa body |
| `GET /auth/me` | – | 200 | `Profile` |
| `POST /auth/change-password` | `ChangePasswordInput` | 200 | tanpa `data` |
| `POST /auth/register` | `RegisterInput` | 202 | tanpa `data`, `code: "registration_received"` |
| `POST /auth/verify-email` | `VerifyEmailInput` | 200 | tanpa `data`, `code: "email_verified"` |
| `POST /auth/resend-verification` | `ResendVerificationInput` | 202 | tanpa `data`, `code: "verification_sent"` |
| `POST /auth/forgot-password` | `ForgotPasswordInput` | 202 | tanpa `data`, `code: "reset_email_sent"` |
| `POST /auth/reset-password` | `ResetPasswordInput` | 200 | tanpa `data`, `code: "password_reset"` |
| `POST /auth/google` | `GoogleLoginInput` | 200 | `SessionUser`, `code: "login_success"` |
| `POST /auth/me/deletion` | `RequestDeletionInput` | 202 | `AccountDeletion` |
| `PATCH /auth/me` | `UpdateProfileInput` | 200 | `Profile` |
| `POST /auth/otp` | `RequestOtpInput` | 204 | tanpa body |
| `GET /admin/users` | query `AdminListUsersQuery` | 200 | `AdminUser[]` + `meta` |
| `PATCH /admin/users/:id/status` | `UpdateUserStatusInput` | 200 | `AdminUser` |

Tipe body dan query:

```ts
interface LoginInput {
  email: string; // email
  password: string; // 1–256 karakter
}

interface ChangePasswordInput {
  currentPassword: string; // 1–256 karakter
  newPassword: string; // 12 karakter s.d. 72 byte, beda dari password lama
}

interface RegisterInput {
  name: string; // 1–100 karakter
  email: string; // email
  password: string; // 12 karakter s.d. 72 byte
}

interface VerifyEmailInput {
  token: string; // 1–256 karakter
}

interface ResendVerificationInput {
  email: string; // email
}

interface ForgotPasswordInput {
  email: string; // email
}

interface ResetPasswordInput {
  token: string; // 1–256 karakter
  newPassword: string; // 12 karakter s.d. 72 byte
}

interface GoogleLoginInput {
  credential: string; // 1–4.096 karakter
}

interface RequestDeletionInput {
  otpCode: string; // 6 digit
}

// Minimal satu field.
interface UpdateProfileInput {
  name?: string; // 1–100 karakter
  avatarUrl?: string | null; // URL https, maks 2048; null = hapus
}

interface RequestOtpInput {
  purpose: "WITHDRAWAL" | "BANK_ACCOUNT" | "ACCOUNT_DELETION" | "BUSINESS_CLOSE";
}

interface AdminListUsersQuery extends PaginationQuery {
  search?: string; // 1–100 karakter
}

interface UpdateUserStatusInput {
  active: boolean;
  reason?: string; // 3–500 karakter
}
```

Tipe respons:

```ts
interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  deletionCancelled: boolean; // true = login ini membatalkan penghapusan akun
}

interface Profile {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  role: UserRole;
  emailVerified: boolean;
  hasPassword: boolean;
  providers: "GOOGLE"[];
  createdAt: IsoDateTime;
}

interface AccountDeletion {
  deletionRequestedAt: IsoDateTime | null;
  deletionScheduledAt: IsoDateTime | null; // +30 hari
}

interface AdminUser {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  role: UserRole;
  active: boolean;
  emailVerifiedAt: IsoDateTime | null;
  deletionScheduledAt: IsoDateTime | null;
  deletedAt: IsoDateTime | null;
  createdAt: IsoDateTime;
}
```

---

## Endpoint Qrave

Setiap kelompok berisi daftar endpoint, lalu tipe body, query, dan responsnya. Cara membacanya ada di [Bentuk body & respons](#bentuk-body--respons). Aturan bisnis dan error per endpoint ada di dokumen domain yang ditautkan di kolom **Dokumen**. Semua path relatif terhadap `/api/v1`. Prefix mount diatur di `src/routes.ts`.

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
| GET | `/businesses/:businessId/outlets` | OWNER/ADMIN | Daftar outlet (`page`, `pageSize`, `search`, `active`) | [21](21-multi-tenant.md) |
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

#### Body & respons: Business & anggota

| Endpoint | Body / query | Sukses | `data` |
|---|---|---|---|
| `POST /businesses` | `CreateBusinessInput` | 201 | `Business` |
| `GET /businesses` | – | 200 | `MyBusiness[]` |
| `GET /businesses/:businessId` | – | 200 | `BusinessDetail` |
| `PATCH /businesses/:businessId` | `UpdateBusinessInput` | 200 | `Business` |
| `GET /businesses/:businessId/close-check` | – | 200 | `CloseCheck` |
| `POST /businesses/:businessId/close` | `CloseBusinessInput` | 200 | `ClosedBusiness` |
| `GET /businesses/:businessId/members` | – | 200 | `BusinessMember[]` |
| `POST /businesses/:businessId/members` | `AddBusinessMemberInput` | 201 | `BusinessMember` |
| `DELETE /businesses/:businessId/members/:memberId` | – | 204 | tanpa body |
| `GET /businesses/:businessId/outlets` | query `ListOutletsQuery` | 200 | `Outlet[]` + `meta` |
| `POST /businesses/:businessId/outlets` | `CreateOutletInput` | 201 | `Outlet` |
| `PATCH /businesses/:businessId/outlets/:outletId/status` | `OutletStatusInput` | 200 | `Outlet` |
| `GET /businesses/:businessId/piti/sub-merchants` | – | 200 | `PitiSubMerchant[]` |
| `POST /businesses/:businessId/piti/sub-merchants` | `CreatePitiSubMerchantInput` + `Idempotency-Key` (wajib) | 201 | `PitiSubMerchant` |
| `GET /businesses/:businessId/piti/sub-merchants/:subMerchantId` | – | 200 | `PitiSubMerchantDetail` |
| `GET /businesses/:businessId/piti/sub-merchants/:subMerchantId/verification` | – | 200 | `PitiSubMerchantWithVerification` |
| `PATCH /businesses/:businessId/piti/sub-merchants/:subMerchantId/verification` | `PitiVerificationInput` | 200 | `PitiSubMerchantWithVerification` |
| `POST /businesses/:businessId/piti/sub-merchants/:subMerchantId/verification/selfie-link` | `PitiSelfieLinkInput` | 200 | `PitiSelfieLink` |
| `PUT /businesses/:businessId/piti/sub-merchants/:subMerchantId/payout-account` | `PitiPayoutAccountInput` | 200 | `PitiSubMerchantWithVerification` |
| `POST /businesses/:businessId/piti/sub-merchants/:subMerchantId/documents` | multipart: file `file`, teks `kind` (`ktp`, `npwp`, `nib`, `akta`, `akta_perubahan`, `sk_kemenkumham`, `bank_book`, `other`) | 201 | `PitiSubMerchantWithVerification` |
| `POST /businesses/:businessId/piti/sub-merchants/:subMerchantId/submit` | `SubmitPitiVerificationInput` | 200 | `PitiSubMerchantWithVerification` |
| `POST /businesses/:businessId/piti/sub-merchants/:subMerchantId/agreement/sign-link` | `PitiSignLinkInput` | 200 | `PitiSubMerchant` |

Tipe body dan query:

```ts
interface CreateBusinessInput {
  name: string; // 2–100 karakter
  legalName?: string; // 1–150 karakter
  phone?: string; // 1–30 karakter
  email?: string; // email
  address?: string; // 1–500 karakter
}

// Minimal satu field.
interface UpdateBusinessInput {
  name?: string; // 2–100 karakter
  legalName?: string | null; // 1–150 karakter
  phone?: string | null; // 1–30 karakter
  email?: string | null; // email
  address?: string | null; // 1–500 karakter
}

interface CloseBusinessInput {
  confirmName: string; // harus sama dengan nama usaha
  otpCode: string; // 6 digit
}

interface AddBusinessMemberInput {
  email: string; // email
}

interface ListOutletsQuery extends PaginationQuery {
  search?: string; // nama atau kode
  active?: "true" | "false";
}

interface CreateOutletInput {
  name: string; // 2–100 karakter
  code: string; // 2–20 karakter: huruf, angka, "-"; dijadikan huruf besar
  phone?: string; // 1–30 karakter
  address?: string; // 1–500 karakter
  timezone?: string; // nama zona IANA, default "Asia/Jakarta"
}

interface OutletStatusInput {
  active: boolean;
}

interface CreatePitiSubMerchantInput {
  name: string; // 1–200 karakter
  displayName: string; // 1–120 karakter
  owner: {
    name: string; // 1–120 karakter
    email: string; // email
  };
  consent: true;
}

// Diteruskan apa adanya ke Piti (validator akhir). Minimal satu field.
type PitiVerificationInput = Record<string, unknown>;

interface PitiSelfieLinkInput {
  email: string; // email
}

// Diteruskan apa adanya ke Piti (validator akhir). Minimal satu field.
type PitiPayoutAccountInput = Record<string, unknown>;

interface SubmitPitiVerificationInput {
  consent: true;
  acceptTerms?: string; // 1–120 karakter
  ownerEmail?: string; // email
}

interface PitiSignLinkInput {
  name?: string; // 1–120 karakter
  email?: string; // email
}
```

Tipe respons:

```ts
interface Business {
  id: string;
  name: string;
  slug: string;
  legalName: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  active: boolean;
  suspendedAt: IsoDateTime | null;
  suspendReason: string | null;
  closedAt: IsoDateTime | null;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

interface MyBusiness {
  id: string;
  name: string;
  slug: string;
  suspended: boolean;
  role: BusinessRole | null; // null = hanya staf outlet
  outlets: { id: string; name: string; code: string; role: OutletRole | null }[];
}

interface BusinessDetail extends Business {
  entitlement: Entitlement;
  myRole: BusinessRole;
}

interface BusinessMember {
  id: string;
  role: BusinessRole;
  createdAt: IsoDateTime;
  user: { id: string; name: string; email: string; avatarUrl: string | null };
}

interface CloseCheck {
  closable: boolean;
  blockers: {
    balances: {
      outletId: string;
      outletName: string;
      availableBalance: DecimalString;
      pendingBalance: DecimalString;
    }[];
    pendingWithdrawals: number;
    openShifts: number;
    pendingPayments: number;
  };
}

interface ClosedBusiness {
  id: string;
  name: string;
  active: boolean;
  closedAt: IsoDateTime | null;
}

interface PitiSubMerchant {
  id: string;
  name: string;
  displayName: string;
  status: "draft" | "submitted" | "rejected" | "live" | "suspended";
  verificationStatus: string | null; // status dari Piti
  agreementStatus: string | null;
  verificationNote: string | null;
  submittedAt: IsoDateTime | null;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

interface PitiSubMerchantDetail extends PitiSubMerchantWithVerification {
  nmid: string | null;
  agreement: {
    status: string | null;
    signerEmail: string | null;
    signedAt: string | null;
    linkSentAt: string | null;
    linkExpiresAt: string | null;
  } | null;
}

interface PitiVerification {
  status: string | null;
  businessType: string | null;
  missing: string[];
  steps: {
    key: string | null;
    title: string | null;
    complete: boolean;
    missing: string[];
    fixNote: string | null;
  }[];
  documents: {
    id: string | null;
    kind: string | null;
    filename: string | null;
    contentType: string | null;
    size: number | null;
    source: string | null;
    createdAt: string | null;
  }[];
  payoutAccount: {
    bank: string | null;
    bankName: string | null;
    accountNumber: string | null;
    holderName: string | null;
    status: string | null;
    note: string | null;
  } | null;
  submittedAt: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  reviewItems: { step: string | null; note: string | null }[];
}

interface PitiSubMerchantWithVerification extends PitiSubMerchant {
  verification: PitiVerification | null;
}

interface PitiSelfieLink {
  email: string;
  expiresAt: string | null;
}
```

### Outlet, anggota outlet & charge setting

| Method | Path | Akses | Keterangan | Dokumen |
|---|---|---|---|---|
| GET | `/outlets/:outletId` | staf outlet | Detail outlet | [21](21-multi-tenant.md) |
| PATCH | `/outlets/:outletId` | OWNER/ADMIN | Ubah data outlet | [21](21-multi-tenant.md) |
| GET | `/outlets/:outletId/members` | MANAGER | Daftar staf outlet (`page`, `pageSize`, `search`, `role`) | [21](21-multi-tenant.md) |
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

#### Body & respons: Outlet, anggota outlet & charge setting

| Endpoint | Body / query | Sukses | `data` |
|---|---|---|---|
| `GET /outlets/:outletId` | – | 200 | `OutletDetail` |
| `PATCH /outlets/:outletId` | `UpdateOutletInput` | 200 | `Outlet` |
| `GET /outlets/:outletId/members` | query `ListOutletMembersQuery` | 200 | `OutletMember[]` + `meta` |
| `POST /outlets/:outletId/members` | `AddOutletMemberInput` | 201 | `CreatedOutletMember` |
| `POST /outlets/:outletId/members/:memberId/resend-setup` | – | 204 | tanpa body |
| `PATCH /outlets/:outletId/members/:memberId` | `UpdateOutletMemberInput` | 200 | `OutletMember` |
| `DELETE /outlets/:outletId/members/:memberId` | – | 204 | tanpa body |
| `GET /outlets/:outletId/charge-setting` | – | 200 | `ChargeSetting \| null` |
| `PUT /outlets/:outletId/charge-setting` | `ChargeSettingInput` | 200 | `ChargeSetting` |
| `GET /outlets/:outletId/receipt-setting` | – | 200 | `ReceiptSetting` |
| `PUT /outlets/:outletId/receipt-setting` | `ReceiptSettingInput` | 200 | `ReceiptSetting` |
| `POST /outlets/:outletId/receipt-setting/preview` | `ReceiptSettingInput` | 200 | `ReceiptPreview` |

Tipe body dan query:

```ts
// Minimal satu field.
interface UpdateOutletInput {
  name?: string; // 2–100 karakter
  code?: string; // 2–20 karakter: huruf, angka, "-"; dijadikan huruf besar
  phone?: string | null; // 1–30 karakter
  address?: string | null; // 1–500 karakter
  timezone?: string; // nama zona IANA
}

interface ListOutletMembersQuery extends PaginationQuery {
  search?: string; // nama atau email
  role?: OutletRole;
}

interface AddOutletMemberInput {
  email: string; // email
  role: OutletRole;
  name?: string; // 1–100 karakter; wajib bila email belum terdaftar
}

interface UpdateOutletMemberInput {
  role: OutletRole;
}

// mode NONE: name & rate dikosongkan. Selain NONE: name wajib, rate > 0.
interface ChargeSettingInput {
  tax: {
    mode: ChargeMode;
    name?: string | null; // 1–50 karakter
    rate?: number; // 0–100, maks 2 desimal, default 0
  };
  serviceCharge: {
    mode: ChargeMode;
    name?: string | null; // 1–50 karakter
    rate?: number; // 0–100, maks 2 desimal, default 0
  };
}

// Mengganti seluruh pengaturan: field yang tidak dikirim kembali ke default.
interface ReceiptSettingInput {
  header?: string | null; // maks 300 karakter
  footer?: string | null; // maks 300 karakter
  paperWidth?: number; // 58 atau 80, default 58
  taxId?: string | null; // maks 40 karakter
}
```

Tipe respons:

```ts
interface OutletDetail extends Outlet {
  chargeSetting: ChargeSetting | null;
  myRole: OutletRole | null; // null = OWNER/ADMIN business yang bukan staf outlet
  isBusinessAdmin: boolean;
}

interface ChargeSetting {
  id: string;
  outletId: string;
  taxMode: ChargeMode;
  taxName: string | null;
  taxRate: DecimalString;
  serviceChargeMode: ChargeMode;
  serviceChargeName: string | null;
  serviceChargeRate: DecimalString;
  effectiveFrom: IsoDateTime;
  effectiveUntil: IsoDateTime | null;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

interface OutletMember {
  id: string;
  role: OutletRole;
  createdAt: IsoDateTime;
  user: OutletMemberUser;
}

interface OutletMemberUser {
  id: string;
  name: string;
  email: string;
  avatarUrl: string | null;
  emailVerifiedAt: IsoDateTime | null; // null = akun belum diaktifkan
}

interface CreatedOutletMember extends OutletMember {
  accountCreated: boolean; // true = akun baru dibuat dan link buat password dikirim
}

interface ReceiptSetting {
  header: string | null;
  footer: string | null;
  paperWidth: number;
  taxId: string | null;
  charsPerLine: number;
}

interface ReceiptPreview {
  paperWidth: number;
  charsPerLine: number;
  text: string; // tampilkan di <pre> monospace
}
```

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

#### Body & respons: Katalog (business)

| Endpoint | Body / query | Sukses | `data` |
|---|---|---|---|
| `GET /businesses/:businessId/categories` | – | 200 | `Category[]` |
| `POST /businesses/:businessId/categories` | `CreateCategoryInput` | 201 | `Category` |
| `PATCH /businesses/:businessId/categories/:categoryId` | `UpdateCategoryInput` | 200 | `Category` |
| `GET /businesses/:businessId/products` | query `ListProductsQuery` | 200 | `ProductListItem[]` + `meta` |
| `POST /businesses/:businessId/products` | `CreateProductInput` | 201 | `Product` |
| `GET /businesses/:businessId/products/:productId` | – | 200 | `ProductDetail` |
| `PATCH /businesses/:businessId/products/:productId` | `UpdateProductInput` | 200 | `Product` |
| `PUT /businesses/:businessId/products/:productId/image` | multipart: file `image` (maks 5 MB) | 200 | `Product` |
| `DELETE /businesses/:businessId/products/:productId/image` | – | 200 | `Product` |
| `PUT /businesses/:businessId/products/:productId/modifier-groups` | `SetProductModifierGroupsInput` | 200 | `ProductDetail` |
| `POST /businesses/:businessId/products/:productId/variants` | `CreateVariantInput` | 201 | `ProductVariant` |
| `PATCH /businesses/:businessId/products/:productId/variants/:variantId` | `UpdateVariantInput` | 200 | `ProductVariant` |
| `GET /businesses/:businessId/modifier-groups` | – | 200 | `ModifierGroup[]` |
| `POST /businesses/:businessId/modifier-groups` | `CreateModifierGroupInput` | 201 | `ModifierGroup` |
| `PATCH /businesses/:businessId/modifier-groups/:groupId` | `UpdateModifierGroupInput` | 200 | `ModifierGroup` |
| `POST /businesses/:businessId/modifier-groups/:groupId/options` | `CreateModifierOptionInput` | 201 | `ModifierOption` |
| `PATCH /businesses/:businessId/modifier-groups/:groupId/options/:optionId` | `UpdateModifierOptionInput` | 200 | `ModifierOption` |

Tipe body dan query:

```ts
interface CreateCategoryInput {
  name: string; // 1–100 karakter
  description?: string; // 1–1.000 karakter
  sortOrder?: number; // bilangan bulat, 0–100.000, default 0
}

// Minimal satu field.
interface UpdateCategoryInput {
  name?: string; // 1–100 karakter
  description?: string | null; // 1–1.000 karakter
  sortOrder?: number; // bilangan bulat, 0–100.000
  active?: boolean;
}

interface ListProductsQuery extends PaginationQuery {
  search?: string; // 1–100 karakter
  categoryId?: string; // UUID
  active?: "true" | "false";
}

interface CreateProductInput {
  name: string; // 1–150 karakter
  description?: string; // 1–1.000 karakter
  sku?: string; // 1–50 karakter
  categoryId?: string | null; // UUID
}

// Minimal satu field.
interface UpdateProductInput {
  name?: string; // 1–150 karakter
  description?: string | null; // 1–1.000 karakter
  sku?: string | null; // 1–50 karakter
  categoryId?: string | null; // UUID
  active?: boolean;
}

interface SetProductModifierGroupsInput {
  modifierGroupIds: string[]; // maks 20 id, tidak boleh dobel
}

interface CreateVariantInput {
  name: string; // 1–100 karakter
  sku?: string; // 1–50 karakter
  sortOrder?: number; // bilangan bulat, 0–100.000, default 0
}

// Minimal satu field.
interface UpdateVariantInput {
  name?: string; // 1–100 karakter
  sku?: string | null; // 1–50 karakter
  sortOrder?: number; // bilangan bulat, 0–100.000
  active?: boolean;
}

interface CreateModifierGroupInput {
  name: string; // 1–100 karakter
  minSelection?: number; // 0–50, default 0, tidak boleh lebih dari maxSelection
  maxSelection?: number; // bilangan bulat, 1–50, default 1
}

// Minimal satu field.
interface UpdateModifierGroupInput {
  name?: string; // 1–100 karakter
  minSelection?: number; // bilangan bulat, 0–50
  maxSelection?: number; // bilangan bulat, 1–50
  active?: boolean;
}

interface CreateModifierOptionInput {
  name: string; // 1–100 karakter
  priceAdjustment?: number; // rupiah, min 0, maks 2 desimal, default 0
  sortOrder?: number; // bilangan bulat, 0–100.000, default 0
}

// Minimal satu field.
interface UpdateModifierOptionInput {
  name?: string; // 1–100 karakter
  priceAdjustment?: number; // rupiah, min 0, maks 2 desimal
  sortOrder?: number; // bilangan bulat, 0–100.000
  active?: boolean;
}
```

Tipe respons:

```ts
interface Category {
  id: string;
  businessId: string;
  name: string;
  description: string | null;
  sortOrder: number;
  active: boolean;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

interface Product {
  id: string;
  businessId: string;
  categoryId: string | null;
  name: string;
  description: string | null;
  sku: string | null;
  active: boolean;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
  image: ProductImage | null;
}

interface ProductListItem {
  id: string;
  name: string;
  sku: string | null;
  active: boolean;
  categoryId: string | null;
  category: Ref | null;
  _count: { variants: number };
  image: ProductImage | null;
}

interface ProductDetail extends Product {
  category: Ref | null;
  variants: ProductVariant[];
  modifierGroups: {
    sortOrder: number;
    modifierGroup: { id: string; name: string; active: boolean };
  }[];
}

interface ProductVariant {
  id: string;
  productId: string;
  name: string;
  sku: string | null;
  sortOrder: number;
  active: boolean;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

interface ModifierGroup {
  id: string;
  businessId: string;
  name: string;
  minSelection: number;
  maxSelection: number;
  required: boolean;
  active: boolean;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
  options: ModifierOption[];
}

interface ModifierOption {
  id: string;
  modifierGroupId: string;
  name: string;
  priceAdjustment: DecimalString;
  sortOrder: number;
  active: boolean;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}
```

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
| GET | `/outlets/:outletId/stock/movements` | MANAGER | Riwayat stok (`page`, `pageSize`, `productId`, `variantId`, `type`, `from`, `to`) | [37](37-stok.md) |
| POST | `/outlets/:outletId/stock/movements` | MANAGER | Barang masuk, terbuang, atau koreksi (`Idempotency-Key` didukung) | [37](37-stok.md) |

#### Body & respons: Harga, menu & habis (outlet)

| Endpoint | Body / query | Sukses | `data` |
|---|---|---|---|
| `GET /outlets/:outletId/menu` | – | 200 | `Menu` |
| `GET /outlets/:outletId/products` | – | 200 | `OutletProduct[]` |
| `PUT /outlets/:outletId/products/:productId/price` | `OutletPriceInput` | 200 | `OutletProductPrice` |
| `PUT /outlets/:outletId/products/:productId/sold-out` | `SoldOutInput` | 200 | `ProductSoldOut` |
| `PUT /outlets/:outletId/variants/:variantId/sold-out` | `SoldOutInput` | 200 | `VariantSoldOut` |
| `PUT /outlets/:outletId/variants/:variantId/price` | `OutletPriceInput` | 200 | `OutletVariantPrice` |
| `GET /outlets/:outletId/stock` | query `ListStockQuery` | 200 | `StockItem[]` |
| `PUT /outlets/:outletId/stock/tracking` | `StockTrackingInput` | 200 | `StockStatus` |
| `PUT /outlets/:outletId/stock/threshold` | `StockThresholdInput` | 200 | `StockThreshold` |
| `GET /outlets/:outletId/stock/movements` | query `ListMovementsQuery` | 200 | `StockMovement[]` + `meta` |
| `POST /outlets/:outletId/stock/movements` | `StockMovementInput` + `Idempotency-Key` | 201 | `StockStatus` |

Tipe body dan query:

```ts
interface OutletPriceInput {
  price: number; // rupiah, min 0, maks 2 desimal
  active?: boolean; // default true
}

interface SoldOutInput {
  soldOut: boolean;
}

interface ListStockQuery {
  tracked?: "true" | "false";
  low?: "true"; // hanya yang menipis / habis (Pro)
}

interface StockTrackingInput {
  productId: string; // UUID
  variantId?: string; // wajib untuk produk bervarian
  trackStock: boolean;
  quantity?: number; // 0–1.000.000; wajib bila trackStock true, dilarang bila false
}

interface StockThresholdInput {
  productId: string; // UUID
  variantId?: string; // wajib untuk produk bervarian
  lowStockThreshold: number | null; // 1–1.000.000; null = hapus batas
}

interface ListMovementsQuery extends PaginationQuery {
  productId?: string; // UUID
  variantId?: string; // UUID
  type?: StockMovementType;
  from?: IsoDateTime;
  to?: IsoDateTime;
}

// CORRECTION: quantity = sisa stok yang baru, bukan selisih.
type StockMovementInput =
  | {
      type: "RESTOCK";
      productId: string; // UUID
      variantId?: string; // wajib untuk produk bervarian
      quantity: number; // bilangan bulat, 1–1.000.000
      reason?: string; // 3–300 karakter
    }
  | {
      type: "WASTE";
      productId: string; // UUID
      variantId?: string; // wajib untuk produk bervarian
      quantity: number; // bilangan bulat, 1–1.000.000
      reason: string; // 3–300 karakter
    }
  | {
      type: "CORRECTION";
      productId: string; // UUID
      variantId?: string; // wajib untuk produk bervarian
      quantity: number; // bilangan bulat, 0–1.000.000
      reason: string; // 3–300 karakter
    };
```

Tipe respons:

```ts
interface OutletProduct {
  id: string;
  name: string;
  sku: string | null;
  category: Ref | null;
  outletPrices: OutletPrice[];
  variants: { id: string; name: string; outletPrices: OutletPrice[] }[];
}

interface OutletPrice {
  price: DecimalString;
  active: boolean;
}

interface OutletProductPrice {
  id: string;
  outletId: string;
  productId: string;
  price: DecimalString;
  active: boolean;
  soldOutDate: IsoDateTime | null;
  trackStock: boolean;
  stockQty: number;
  lowStockThreshold: number | null;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

interface OutletVariantPrice {
  id: string;
  outletId: string;
  variantId: string;
  price: DecimalString;
  active: boolean;
  soldOutDate: IsoDateTime | null;
  trackStock: boolean;
  stockQty: number;
  lowStockThreshold: number | null;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

interface ProductSoldOut {
  productId: string;
  variantId: null;
  soldOut: boolean;
  soldOutDate: IsoDateTime | null;
}

interface VariantSoldOut {
  productId: string;
  variantId: string;
  soldOut: boolean;
  soldOutDate: IsoDateTime | null;
}

interface StockItem extends StockThreshold {
  productName: string;
  variantName: string | null;
  sku: string | null;
}

interface StockStatus {
  productId: string;
  variantId: string | null;
  trackStock: boolean;
  stockQty: number | null; // null = tidak dilacak
  soldOut: boolean;
}

interface StockThreshold extends StockStatus {
  lowStockThreshold: number | null;
  lowStock: boolean;
}

interface StockMovement {
  id: string;
  type: StockMovementType;
  quantity: number;
  balanceAfter: number;
  reason: string | null;
  createdAt: IsoDateTime;
  product: Ref;
  variant: Ref | null;
  order: { id: string; orderNumber: string } | null;
  createdBy: Ref | null;
}
```

### Meja & QR

| Method | Path | Akses | Keterangan | Dokumen |
|---|---|---|---|---|
| GET | `/outlets/:outletId/tables` | staf outlet | Daftar meja | [24](24-order-kasir-dapur.md) |
| POST | `/outlets/:outletId/tables` | MANAGER | Buat meja (QR token dibuat otomatis) | [24](24-order-kasir-dapur.md) |
| PATCH | `/outlets/:outletId/tables/:tableId` | MANAGER | Ubah meja | [24](24-order-kasir-dapur.md) |
| POST | `/outlets/:outletId/tables/:tableId/rotate-qr` | MANAGER | Ganti QR token (QR lama tidak berlaku) | [24](24-order-kasir-dapur.md) |

#### Body & respons: Meja & QR

| Endpoint | Body / query | Sukses | `data` |
|---|---|---|---|
| `GET /outlets/:outletId/tables` | – | 200 | `DiningTable[]` |
| `POST /outlets/:outletId/tables` | `CreateTableInput` | 201 | `DiningTable` |
| `PATCH /outlets/:outletId/tables/:tableId` | `UpdateTableInput` | 200 | `DiningTable` |
| `POST /outlets/:outletId/tables/:tableId/rotate-qr` | – | 200 | `DiningTable` |

Tipe body dan query:

```ts
interface CreateTableInput {
  name: string; // 1–50 karakter
  capacity?: number; // bilangan bulat, 1–100, default 2
}

// Minimal satu field.
interface UpdateTableInput {
  name?: string; // 1–50 karakter
  capacity?: number; // bilangan bulat, 1–100
  active?: boolean;
}
```

Tipe respons:

```ts
interface DiningTable {
  id: string;
  outletId: string;
  name: string;
  capacity: number;
  qrToken: string;
  active: boolean;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
  qrUrl: string; // isi QR code
}
```

### Publik (QR pelanggan)

Tanpa login, semua memakai `publicLimiter`. QR tidak valid, meja/outlet/business nonaktif, atau paket tanpa fitur `qrOrdering` → `404 not_found`.

| Method | Path | Akses | Keterangan | Dokumen |
|---|---|---|---|---|
| GET | `/public/tables/:qrToken` | publik, limiter `public` | Info meja, outlet, dan menu untuk pelanggan | [24](24-order-kasir-dapur.md) |
| POST | `/public/tables/:qrToken/orders` | publik, limiter `public` | Pelanggan membuat order (status `PENDING_PAYMENT`) | [24](24-order-kasir-dapur.md) |
| GET | `/public/tables/:qrToken/orders/:orderId` | publik, limiter `public` | Status order pelanggan | [24](24-order-kasir-dapur.md) |
| POST | `/public/tables/:qrToken/orders/:orderId/pay` | publik, limiter `public`, fitur `onlinePayment` | Mulai / lanjutkan pembayaran online (Snap). Fitur dicek di service | [25](25-pembayaran-gateway.md) |
| GET | `/public/tables/:qrToken/orders/:orderId/payment` | publik, limiter `public` | Status pembayaran online (dipoll setelah popup ditutup) | [25](25-pembayaran-gateway.md) |

#### Body & respons: Publik (QR pelanggan)

| Endpoint | Body / query | Sukses | `data` |
|---|---|---|---|
| `GET /public/tables/:qrToken` | – | 200 | `PublicTable` |
| `POST /public/tables/:qrToken/orders` | `CreateQrOrderInput` + `Idempotency-Key` | 201 | `Order` |
| `GET /public/tables/:qrToken/orders/:orderId` | – | 200 | `PublicOrder` |
| `POST /public/tables/:qrToken/orders/:orderId/pay` | – | 201, atau 200 bila dipakai ulang | `OnlinePaymentCheckout` |
| `GET /public/tables/:qrToken/orders/:orderId/payment` | – | 200 | `OnlinePaymentStatus` |

Tipe body dan query:

```ts
interface CreateQrOrderInput {
  customerName?: string; // 1–100 karakter
  notes?: string; // 1–500 karakter
  items: OrderItemInput[]; // 1–50 item
}
```

Tipe respons:

```ts
interface PublicTable {
  business: { name: string };
  outlet: {
    id: string;
    name: string;
    address: string | null;
    phone: string | null;
    timezone: string;
  };
  table: Ref;
  onlinePayment: boolean;
  menu: Menu;
}

type PublicOrder = Omit<Order, "createdBy">;

interface OnlinePaymentCheckout {
  paymentId: string;
  amount: DecimalString;
  expiresAt: IsoDateTime | null;
  snapToken: string | null;
  redirectUrl: string | null;
  reused: boolean; // true = checkout yang masih berlaku dipakai lagi (status 200)
}

interface OnlinePaymentStatus {
  order: {
    id: string;
    orderNumber: string;
    status: OrderStatus;
    total: DecimalString;
  };
  payment: {
    id: string;
    status: PaymentStatus;
    method: PaymentMethod;
    amount: DecimalString;
    provider: string | null;
    expiresAt: IsoDateTime | null;
    paidAt: IsoDateTime | null;
  } | null; // null = belum pernah mulai bayar online
}
```

### Order

| Method | Path | Akses | Keterangan | Dokumen |
|---|---|---|---|---|
| GET | `/outlets/:outletId/orders` | staf outlet | Daftar order (`search` nomor order, `status`, `tableId`, `from`, `to`, `needsAttention`) | [24](24-order-kasir-dapur.md) |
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

#### Body & respons: Order

| Endpoint | Body / query | Sukses | `data` |
|---|---|---|---|
| `GET /outlets/:outletId/orders` | query `ListOrdersQuery` | 200 | `OrderListItem[]` + `meta` |
| `GET /outlets/:outletId/orders/:orderId` | – | 200 | `Order` |
| `POST /outlets/:outletId/orders` | `CreatePosOrderInput` + `Idempotency-Key` | 201 | `Order` |
| `POST /outlets/:outletId/orders/:orderId/cancel` | `CancelOrderInput` | 200 | `Order` |
| `POST /outlets/:outletId/orders/:orderId/void-items` | `VoidOrderItemsInput` | 200 | `Order` |
| `POST /outlets/:outletId/orders/:orderId/items` | `AddOrderItemsInput` + `Idempotency-Key` | 200 | `Order` |
| `PUT /outlets/:outletId/orders/:orderId/discount` | `OrderDiscountInput` | 200 | `Order` |
| `DELETE /outlets/:outletId/orders/:orderId/discount` | – | 200 | `Order` |
| `PATCH /outlets/:outletId/orders/:orderId/status` | `UpdateOrderStatusInput` | 200 | `Order` |
| `POST /outlets/:outletId/orders/:orderId/receipt` | – | 200 | `Receipt` |
| `GET /outlets/:outletId/orders/:orderId/kitchen-slip` | – | 200 | `KitchenSlip` |
| `GET /outlets/:outletId/shifts/current` | – | 200 | `Shift \| null` |
| `POST /outlets/:outletId/shifts` | `OpenShiftInput` | 201 | `Shift` |
| `POST /outlets/:outletId/shifts/current/close` | `CloseShiftInput` | 200 | `Shift` |
| `POST /outlets/:outletId/shifts/current/movements` | `CashMovementInput` | 201 | `CashMovement` |
| `GET /outlets/:outletId/shifts` | query `ListShiftsQuery` | 200 | `ShiftListItem[]` + `meta` |
| `GET /outlets/:outletId/shifts/:shiftId` | – | 200 | `Shift` |

Tipe body dan query:

```ts
interface ListOrdersQuery extends PaginationQuery {
  status?: OrderStatus;
  tableId?: string; // UUID
  search?: string; // nomor order, boleh sebagian
  from?: IsoDateTime;
  to?: IsoDateTime;
  needsAttention?: "true" | "false";
}

interface CreatePosOrderInput {
  orderType: OrderType;
  tableId?: string; // dilarang untuk TAKEAWAY
  customerName?: string; // 1–100 karakter
  notes?: string; // 1–500 karakter
  items: OrderItemInput[]; // 1–50 item
}

interface CancelOrderInput {
  reason: string; // 3–300 karakter
}

interface VoidOrderItemsInput {
  reason: string; // 3–300 karakter
  itemIds: string[]; // 1–100 id, tidak boleh dobel
}

interface AddOrderItemsInput {
  items: OrderItemInput[]; // 1–50 item
}

type OrderDiscountInput =
  | {
      type: "PERCENT";
      value: number; // > 0, maks 100, maks 2 desimal
      reason: string; // 3–300 karakter
    }
  | {
      type: "AMOUNT";
      value: number; // rupiah, lebih dari 0, maks 2 desimal
      reason: string; // 3–300 karakter
    };

interface UpdateOrderStatusInput {
  status: "IN_PREPARATION" | "READY" | "SERVED" | "COMPLETED";
}

interface OpenShiftInput {
  openingCash: number; // rupiah, min 0, maks 2 desimal
  notes?: string; // 1–300 karakter
}

interface CloseShiftInput {
  countedCash: number; // rupiah, min 0, maks 2 desimal
  notes?: string; // 1–300 karakter
}

interface CashMovementInput {
  type: CashMovementType;
  amount: number; // rupiah, lebih dari 0, maks 2 desimal
  reason: string; // 3–300 karakter
}

interface ListShiftsQuery extends PaginationQuery {
  status?: ShiftStatus;
  from?: IsoDateTime;
  to?: IsoDateTime;
}
```

Tipe respons:

```ts
interface OrderListItem {
  id: string;
  orderNumber: string;
  orderType: OrderType;
  source: OrderSource;
  status: OrderStatus;
  customerName: string | null;
  total: DecimalString;
  createdAt: IsoDateTime;
  table: Ref | null;
  _count: { items: number };
}

interface Receipt {
  type: "RECEIPT" | "BILL";
  printNumber: number | null; // null untuk tagihan (BILL)
  isCopy: boolean; // true = cetakan kedua dan seterusnya (SALINAN)
  paperWidth: number;
  charsPerLine: number;
  printedAt: IsoDateTime;
  outlet: {
    businessName: string;
    name: string;
    address: string | null;
    phone: string | null;
    taxId: string | null;
    timezone: string;
  };
  header: string | null;
  footer: string | null;
  order: {
    id: string;
    orderNumber: string;
    orderType: OrderType;
    source: OrderSource;
    status: OrderStatus;
    tableName: string | null;
    customerName: string | null;
    createdAt: IsoDateTime;
  };
  cashierName: string | null;
  items: {
    id: string;
    name: string;
    quantity: number;
    unitPrice: DecimalString;
    subtotal: DecimalString;
    modifiers: string[];
    notes: string | null;
  }[];
  totals: {
    subtotal: DecimalString;
    discountAmount: DecimalString;
    discount: {
      type: DiscountType | null;
      rate: DecimalString | null;
      reason: string | null;
    } | null;
    serviceCharge: ReceiptCharge | null;
    tax: ReceiptCharge | null;
    total: DecimalString;
    refundedAmount: DecimalString;
    netTotal: DecimalString;
  };
  payment: {
    method: PaymentMethod;
    methodLabel: string;
    amount: DecimalString;
    cashReceived: DecimalString | null;
    changeAmount: DecimalString | null;
    paidAt: IsoDateTime | null;
  } | null;
  refundedItems: { id: string; name: string; quantity: number }[];
  text: string; // teks siap cetak, font monospace
}

interface ReceiptCharge {
  mode: "INCLUDED" | "ADDED";
  name: string;
  rate: DecimalString;
  amount: DecimalString;
}

interface KitchenSlip {
  paperWidth: number;
  charsPerLine: number;
  printedAt: IsoDateTime;
  order: {
    id: string;
    orderNumber: string;
    orderType: OrderType;
    status: "COMPLETED" | "PLACED" | "IN_PREPARATION" | "READY" | "SERVED";
    tableName: string | null;
    customerName: string | null;
    notes: string | null;
    createdAt: IsoDateTime;
  };
  items: {
    id: string;
    name: string;
    quantity: number;
    modifiers: string[];
    notes: string | null;
  }[];
  text: string; // teks siap cetak, font monospace
}

interface Shift {
  id: string;
  status: ShiftStatus;
  openedAt: IsoDateTime;
  closedAt: IsoDateTime | null;
  openedBy: Ref | null;
  closedBy: Ref | null;
  openingCash: DecimalString;
  openingNotes: string | null;
  closingNotes: string | null;
  countedCash: DecimalString | null;
  difference: DecimalString | null;
  movements: ShiftMovement[];
  blind: boolean; // true = kasir: sales, cash, refunds bernilai null
  sales: {
    count: number;
    total: DecimalString;
    byMethod: { method: PaymentMethod; count: number; amount: DecimalString }[];
  } | null;
  cash: {
    openingCash: DecimalString;
    cashSales: DecimalString;
    cashIn: DecimalString;
    cashOut: DecimalString;
    cashPaymentRefunds: DecimalString;
    cashRefunds: DecimalString;
    expectedCash: DecimalString;
  } | null;
  refunds: { cashRefundCount: number; paymentRefundCount: number } | null;
}

interface ShiftMovement {
  id: string;
  type: CashMovementType;
  amount: DecimalString;
  reason: string;
  createdAt: IsoDateTime;
  createdBy: Ref | null;
}

interface CashMovement {
  id: string;
  shiftId: string;
  outletId: string;
  type: CashMovementType;
  amount: DecimalString;
  reason: string;
  createdById: string | null;
  createdAt: IsoDateTime;
}

interface ShiftListItem {
  id: string;
  outletId: string;
  status: ShiftStatus;
  openedById: string | null;
  closedById: string | null;
  openingCash: DecimalString;
  expectedCash: DecimalString | null;
  countedCash: DecimalString | null;
  difference: DecimalString | null;
  openingNotes: string | null;
  closingNotes: string | null;
  openedAt: IsoDateTime;
  closedAt: IsoDateTime | null;
  openedBy: Ref | null;
  closedBy: Ref | null;
}
```

### Pembayaran & refund

| Method | Path | Akses | Keterangan | Dokumen |
|---|---|---|---|---|
| POST | `/outlets/:outletId/orders/:orderId/payments` | MANAGER/CASHIER | Catat pembayaran manual di kasir (tunai, dan lain-lain) | [25](25-pembayaran-gateway.md) |
| POST | `/outlets/:outletId/orders/:orderId/cash-refunds` | MANAGER | Refund tunai untuk item yang batal setelah order lunas | [25](25-pembayaran-gateway.md) |
| POST | `/outlets/:outletId/payments/:paymentId/refund` | MANAGER | Refund penuh pembayaran manual | [25](25-pembayaran-gateway.md) |

Pembayaran online pelanggan ada di bagian [Publik](#publik-qr-pelanggan).

#### Body & respons: Pembayaran & refund

| Endpoint | Body / query | Sukses | `data` |
|---|---|---|---|
| `POST /outlets/:outletId/orders/:orderId/payments` | `RecordPaymentInput` + `Idempotency-Key` | 201 | `RecordPaymentResult` |
| `POST /outlets/:outletId/orders/:orderId/cash-refunds` | `CashRefundInput` + `Idempotency-Key` | 201 | `CashRefundResult` |
| `POST /outlets/:outletId/payments/:paymentId/refund` | `RefundPaymentInput` | 200 | `RefundPaymentResult` |

Tipe body dan query:

```ts
interface RecordPaymentInput {
  method: "CASH" | "DEBIT_CARD" | "CREDIT_CARD" | "QRIS" | "BANK_TRANSFER" | "OTHER";
  cashReceived?: number; // wajib untuk CASH, dilarang untuk metode lain; maks 2 desimal
  notes?: string; // 1–300 karakter
}

interface CashRefundInput {
  reason: string; // 3–300 karakter
  returnStock?: boolean; // true = barang kembali ke stok
  itemIds?: string[]; // 1–100 id, tidak boleh dobel; kosong = semua item tersisa
}

interface RefundPaymentInput {
  reason: string; // 3–300 karakter
  returnStock?: boolean; // true = barang kembali ke stok
}
```

Tipe respons:

```ts
interface Payment {
  id: string;
  outletId: string;
  orderId: string;
  recordedById: string | null;
  shiftId: string | null;
  refundShiftId: string | null;
  method: PaymentMethod;
  status: PaymentStatus;
  amount: DecimalString;
  cashReceived: DecimalString | null;
  changeAmount: DecimalString | null;
  provider: string | null;
  providerReference: string | null;
  gatewayMerchantId: string | null;
  paidAt: IsoDateTime | null;
  expiresAt: IsoDateTime | null;
  notes: string | null;
  checkoutToken: string | null;
  checkoutUrl: string | null;
  refundRequiredAt: IsoDateTime | null;
  refundedAt: IsoDateTime | null;
  refundReference: string | null;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

interface RecordPaymentResult {
  payment: Payment;
  order: { id: string; orderNumber: string; status: OrderStatus };
}

interface CashRefundResult {
  refund: {
    id: string;
    amount: DecimalString;
    reason: string;
    createdAt: IsoDateTime;
    items: {
      id: string;
      productName: string;
      variantName: string | null;
      quantity: number;
    }[];
  };
  order: {
    id: string;
    status: OrderStatus;
    total: DecimalString;
    refundedAmount: DecimalString;
  };
}

interface RefundPaymentResult {
  payment: Payment;
  order: { id: string; status: OrderStatus };
}
```

### Dapur

Semua butuh fitur `kds` (paket FREE tidak punya).

| Method | Path | Akses | Keterangan | Dokumen |
|---|---|---|---|---|
| GET | `/outlets/:outletId/kitchen/tickets` | staf outlet, fitur `kds` | Daftar tiket dapur | [24](24-order-kasir-dapur.md) |
| PATCH | `/outlets/:outletId/kitchen/tickets/:ticketId` | MANAGER/KITCHEN_STAFF, fitur `kds` | Ubah status semua item di tiket | [24](24-order-kasir-dapur.md) |
| PATCH | `/outlets/:outletId/kitchen/tickets/:ticketId/items/:itemId` | MANAGER/KITCHEN_STAFF, fitur `kds` | Ubah status satu item tiket | [24](24-order-kasir-dapur.md) |
| POST | `/outlets/:outletId/kitchen/tickets/:ticketId/items/:itemId/unavailable` | MANAGER/KITCHEN_STAFF, fitur `kds` | Item tidak bisa dibuat (bahan habis), produk/varian otomatis ditandai habis | [24](24-order-kasir-dapur.md) |

#### Body & respons: Dapur

| Endpoint | Body / query | Sukses | `data` |
|---|---|---|---|
| `GET /outlets/:outletId/kitchen/tickets` | query `ListTicketsQuery` | 200 | `KitchenTicket[]` + `meta: { serverTime }` |
| `PATCH /outlets/:outletId/kitchen/tickets/:ticketId` | `UpdateKitchenStatusInput` | 200 | `KitchenTicket` |
| `PATCH /outlets/:outletId/kitchen/tickets/:ticketId/items/:itemId` | `UpdateKitchenStatusInput` | 200 | `KitchenTicket` |
| `POST /outlets/:outletId/kitchen/tickets/:ticketId/items/:itemId/unavailable` | – | 200 | `KitchenTicket` |

Tipe body dan query:

```ts
interface ListTicketsQuery {
  status?: KitchenStatus; // kosong = tiket aktif
  updatedSince?: IsoDateTime; // untuk polling, isi meta.serverTime sebelumnya
}

interface UpdateKitchenStatusInput {
  status: "IN_PROGRESS" | "READY";
}
```

Tipe respons:

```ts
interface KitchenTicket {
  id: string;
  outletId: string;
  orderId: string;
  ticketNumber: string;
  status: KitchenStatus;
  sentAt: IsoDateTime;
  completedAt: IsoDateTime | null;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
  order: {
    id: string;
    orderNumber: string;
    orderType: OrderType;
    source: OrderSource;
    status: OrderStatus;
    customerName: string | null;
    notes: string | null;
    table: Ref | null;
  };
  items: KitchenTicketItem[];
}

interface KitchenTicketItem {
  id: string;
  kitchenTicketId: string;
  orderItemId: string;
  quantity: number;
  status: KitchenStatus;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
  orderItem: {
    productName: string;
    variantName: string | null;
    notes: string | null;
    unavailableAt: IsoDateTime | null;
    voidedAt: IsoDateTime | null;
    modifiers: { name: string }[];
  };
}
```

### Langganan / billing

| Method | Path | Akses | Keterangan | Dokumen |
|---|---|---|---|---|
| GET | `/plans` | publik | Daftar paket & harga (halaman harga) | [22](22-paket-langganan.md) |
| POST | `/businesses/:businessId/subscription/checkout` | OWNER | Mulai bayar paket lewat gateway | [22](22-paket-langganan.md) |
| GET | `/businesses/:businessId/subscription/payments/:paymentId` | OWNER/ADMIN | Status pembayaran langganan (+ `invoice` setelah lunas) | [22](22-paket-langganan.md) |
| GET | `/businesses/:businessId/subscription/invoices` | OWNER/ADMIN | Daftar invoice langganan (`page`, `pageSize`) | [22](22-paket-langganan.md#invoice-langganan) |
| GET | `/businesses/:businessId/subscription/invoices/:invoiceId` | OWNER/ADMIN | Detail invoice | [22](22-paket-langganan.md#invoice-langganan) |

#### Body & respons: Langganan / billing

| Endpoint | Body / query | Sukses | `data` |
|---|---|---|---|
| `GET /plans` | – | 200 | `Plan[]` |
| `POST /businesses/:businessId/subscription/checkout` | `SubscriptionCheckoutInput` | 201 | `SubscriptionCheckout` |
| `GET /businesses/:businessId/subscription/payments/:paymentId` | – | 200 | `SubscriptionPayment` |
| `GET /businesses/:businessId/subscription/invoices` | query `PaginationQuery` | 200 | `InvoiceListItem[]` + `meta` |
| `GET /businesses/:businessId/subscription/invoices/:invoiceId` | – | 200 | `Invoice` |

Tipe body dan query:

```ts
interface SubscriptionCheckoutInput {
  planPriceId: string; // UUID
}
```

Tipe respons:

```ts
interface Plan {
  code: string;
  name: string;
  description: string | null;
  maxOutlets: number | null;
  maxUsers: number | null;
  features: PlanFeatures;
  prices: {
    id: string;
    interval: BillingInterval;
    amount: DecimalString;
    discountAmount: DecimalString;
    currency: string;
  }[];
}

interface SubscriptionCheckout {
  paymentId: string;
  subscriptionId: string;
  amount: DecimalString;
  currency: string;
  expiresAt: IsoDateTime;
  snapToken: string | null;
  redirectUrl: string;
}

interface SubscriptionPayment {
  id: string;
  amount: DecimalString;
  currency: string;
  status: SubscriptionPaymentStatus;
  provider: string | null;
  paidAt: IsoDateTime | null;
  expiresAt: IsoDateTime | null;
  createdAt: IsoDateTime;
  invoice: InvoiceRef | null; // terisi setelah lunas
  subscription: {
    id: string;
    status: SubscriptionStatus;
    currentPeriodStart: IsoDateTime | null;
    currentPeriodEnd: IsoDateTime | null;
    plan: PlanRef;
    planPrice: { interval: BillingInterval };
  };
}
```

### Webhook

Di-mount **sebelum** `requireCsrfHeader`, jadi tidak butuh header `X-Requested-With`. Tanpa login. Keamanan dari signature, lalu status dicek ulang ke API gateway. Body dikirim oleh gateway, bukan frontend. Respons sukses: 200 `{ "success": true }`.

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

#### Body & respons: Saldo

| Endpoint | Body / query | Sukses | `data` |
|---|---|---|---|
| `GET /outlets/:outletId/balance` | – | 200 | `Balance` |
| `GET /outlets/:outletId/balance/transactions` | query `ListBalanceTransactionsQuery` | 200 | `BalanceTransaction[]` + `meta` |

Tipe body dan query:

```ts
interface ListBalanceTransactionsQuery extends PaginationQuery {
  type?: BalanceTransactionType;
  status?: BalanceTransactionStatus;
  from?: IsoDateTime;
  to?: IsoDateTime;
}
```

Tipe respons:

```ts
interface Balance {
  availableBalance: DecimalString;
  pendingBalance: DecimalString;
  outstandingRefund: DecimalString;
  currency: string;
  nextSettlementAt: IsoDateTime | null; // saldo pending berikutnya cair
}

interface BalanceTransaction {
  id: string;
  type: BalanceTransactionType;
  status: BalanceTransactionStatus;
  amount: DecimalString;
  reference: string | null;
  description: string | null;
  paymentId: string | null;
  withdrawalId: string | null;
  availableAt: IsoDateTime | null;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}
```

### Rekening

| Method | Path | Akses | Keterangan | Dokumen |
|---|---|---|---|---|
| GET | `/outlets/:outletId/bank-account` | MANAGER | Rekening pencairan (nomor ter-mask) | [26](26-saldo-penarikan.md) |
| PUT | `/outlets/:outletId/bank-account` | OWNER + kode OTP `BANK_ACCOUNT` | Tambah / ganti rekening, menunggu verifikasi super admin | [26](26-saldo-penarikan.md) |

#### Body & respons: Rekening

| Endpoint | Body / query | Sukses | `data` |
|---|---|---|---|
| `GET /outlets/:outletId/bank-account` | – | 200 | `BankAccount \| null` |
| `PUT /outlets/:outletId/bank-account` | `UpsertBankAccountInput` | 200 | `BankAccount` |

Tipe body dan query:

```ts
interface UpsertBankAccountInput {
  bankName: string; // 2–50 karakter
  accountName: string; // 2–100 karakter
  accountNumber: string; // 5–20 digit; spasi dan strip dibuang
  otpCode: string; // 6 digit
}
```

Tipe respons:

```ts
interface BankAccount {
  id: string;
  bankName: string;
  accountName: string;
  accountNumberMasked: string;
  status: BankAccountStatus;
  verifiedAt: IsoDateTime | null;
  rejectionReason: string | null;
  createdAt: IsoDateTime;
}
```

### Penarikan

| Method | Path | Akses | Keterangan | Dokumen |
|---|---|---|---|---|
| GET | `/outlets/:outletId/withdrawals` | MANAGER | Riwayat penarikan outlet (`status`, `from`, `to`) | [26](26-saldo-penarikan.md) |
| POST | `/outlets/:outletId/withdrawals` | OWNER + kode OTP `WITHDRAWAL` | Ajukan penarikan saldo | [26](26-saldo-penarikan.md) |

#### Body & respons: Penarikan

| Endpoint | Body / query | Sukses | `data` |
|---|---|---|---|
| `GET /outlets/:outletId/withdrawals` | query `ListWithdrawalsQuery` | 200 | `Withdrawal[]` + `meta` |
| `POST /outlets/:outletId/withdrawals` | `RequestWithdrawalInput` | 201 | `Withdrawal` |

Tipe body dan query:

```ts
interface RequestWithdrawalInput {
  amount: number; // bilangan bulat, > 0
  otpCode: string; // 6 digit
}
```

Tipe respons:

```ts
interface Withdrawal {
  id: string;
  outletId: string;
  amount: DecimalString;
  adminFee: DecimalString;
  netAmount: DecimalString;
  status: WithdrawalStatus;
  transferReference: string | null;
  failureReason: string | null;
  requestedAt: IsoDateTime;
  processedAt: IsoDateTime | null;
  completedAt: IsoDateTime | null;
  requestedBy: Ref | null;
  bankAccount: { bankName: string; accountName: string; accountNumberMasked: string };
}
```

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

#### Body & respons: Laporan

| Endpoint | Body / query | Sukses | `data` |
|---|---|---|---|
| `GET /businesses/:businessId/reports/outlets` | query `ReportRangeQuery` | 200 | `OutletComparisonReport` |
| `GET /outlets/:outletId/reports/summary` | query `ReportRangeQuery` | 200 | `SummaryReport` |
| `GET /outlets/:outletId/reports/daily` | query `ReportRangeQuery` | 200 | `DailyReport` |
| `GET /outlets/:outletId/reports/top-products` | query `TopProductsQuery` | 200 | `TopProductsReport` |
| `GET /outlets/:outletId/reports/hourly` | query `ReportRangeQuery` | 200 | `HourlyReport` |
| `GET /outlets/:outletId/reports/categories` | query `ReportRangeQuery` | 200 | `CategoriesReport` |
| `GET /outlets/:outletId/reports/orders.csv` | query `ReportRangeQuery` | 200 | teks CSV |
| `GET /outlets/:outletId/reports/stock` | query `ReportRangeQuery` | 200 | `StockReport` |
| `GET /outlets/:outletId/reports/stock.csv` | query `ReportRangeQuery` | 200 | teks CSV |

Tipe body dan query:

```ts
// Kosong = hari ini (zona waktu outlet).
interface ReportRangeQuery {
  from?: string; // YYYY-MM-DD
  to?: string; // YYYY-MM-DD
}

interface TopProductsQuery {
  from?: string; // YYYY-MM-DD
  to?: string; // YYYY-MM-DD
  limit?: number; // bilangan bulat, 1–50, default 10
}
```

Tipe respons:

```ts
interface ReportRange {
  from: string;
  to: string;
  timezone: string;
}

interface CountAmount {
  count: number;
  amount: DecimalString;
}

interface SummaryReport {
  range: ReportRange;
  sales: {
    orderCount: number;
    subtotal: DecimalString;
    discount: DecimalString;
    tax: DecimalString;
    serviceCharge: DecimalString;
    total: DecimalString;
    averageOrder: DecimalString;
    netTotal: DecimalString;
  };
  refunds: CountAmount;
  cashRefunds: CountAmount;
  cancelledOrders: number;
  paymentMethods: {
    method: string;
    channel: "CASHIER" | "ONLINE";
    orderCount: number;
    amount: DecimalString;
  }[];
}

interface DailyReport {
  range: ReportRange;
  days: { date: string; orderCount: number; sales: DecimalString }[];
}

interface TopProductsReport {
  range: ReportRange;
  products: {
    productId: string | null;
    name: string;
    quantity: number;
    sales: DecimalString;
  }[];
}

interface HourlyReport {
  range: ReportRange;
  hours: { hour: number; orderCount: number; sales: DecimalString }[];
}

interface CategoriesReport {
  range: ReportRange;
  categories: {
    categoryId: string | null;
    name: string;
    quantity: number;
    sales: DecimalString;
  }[];
}

interface StockReport {
  range: ReportRange;
  items: {
    productId: string;
    variantId: string | null;
    productName: string;
    variantName: string | null;
    sku: string | null;
    opening: number;
    restock: number;
    sold: number;
    returned: number;
    waste: number;
    correction: number;
    closing: number;
  }[];
}

interface OutletComparisonReport {
  range: { from: string; to: string };
  outlets: {
    outletId: string;
    name: string;
    code: string;
    timezone: string;
    active: boolean;
    orderCount: number;
    sales: DecimalString;
    averageOrder: DecimalString;
    refunds: CountAmount;
  }[];
}
```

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
| GET | `/admin/withdrawals` | SUPER_ADMIN | Daftar penarikan (`status`, `from`, `to`) | [26](26-saldo-penarikan.md) |
| POST | `/admin/withdrawals/:id/process` | SUPER_ADMIN | Tandai penarikan sedang diproses | [26](26-saldo-penarikan.md) |
| POST | `/admin/withdrawals/:id/complete` | SUPER_ADMIN | Tandai sudah ditransfer (dengan referensi transfer) | [26](26-saldo-penarikan.md) |
| POST | `/admin/withdrawals/:id/reject` | SUPER_ADMIN | Tolak penarikan, saldo dikembalikan | [26](26-saldo-penarikan.md) |
| POST | `/admin/withdrawals/:id/fail` | SUPER_ADMIN | Tandai transfer gagal, saldo dikembalikan | [26](26-saldo-penarikan.md) |

#### Body & respons: Super admin

| Endpoint | Body / query | Sukses | `data` |
|---|---|---|---|
| `GET /admin/dashboard` | – | 200 | `AdminDashboard` |
| `GET /admin/businesses` | query `AdminListBusinessesQuery` | 200 | `AdminBusinessListItem[]` + `meta` |
| `GET /admin/businesses/:id` | – | 200 | `AdminBusinessDetail` |
| `POST /admin/businesses/:id/suspend` | `SuspendBusinessInput` | 200 | `BusinessSuspension` |
| `POST /admin/businesses/:id/unsuspend` | `UnsuspendBusinessInput` (opsional) | 200 | `BusinessSuspension` |
| `GET /admin/payments/needs-refund` | query `NeedsRefundQuery` | 200 | `NeedsRefundPayment[]` + `meta` |
| `POST /admin/payments/:id/mark-refunded` | `MarkRefundedInput` | 200 | `NeedsRefundPayment` |
| `GET /admin/audit-logs` | query `ListAuditLogsQuery` | 200 | `AuditLog[]` + `meta` |
| `POST /admin/businesses/:id/subscription` | `ActivateSubscriptionInput` | 201 | `AdminSubscriptionActivation` |
| `GET /admin/businesses/:id/invoices` | query `PaginationQuery` | 200 | `InvoiceListItem[]` + `meta` |
| `GET /admin/invoices/:id` | – | 200 | `Invoice` |
| `POST /admin/balances/settle` | – | 200 | `SettleResult` |
| `POST /admin/subscriptions/run-jobs` | – | 200 | `SubscriptionJobResult` |
| `GET /admin/bank-accounts` | query `ListBankAccountsQuery` | 200 | `AdminBankAccount[]` + `meta` |
| `POST /admin/bank-accounts/:id/verify` | – | 200 | `AdminBankAccount` |
| `POST /admin/bank-accounts/:id/reject` | `RejectBankAccountInput` | 200 | `AdminBankAccount` |
| `GET /admin/withdrawals` | query `ListWithdrawalsQuery` | 200 | `AdminWithdrawal[]` + `meta` |
| `POST /admin/withdrawals/:id/process` | – | 200 | `AdminWithdrawal` |
| `POST /admin/withdrawals/:id/complete` | `CompleteWithdrawalInput` | 200 | `AdminWithdrawal` |
| `POST /admin/withdrawals/:id/reject` | `WithdrawalReasonInput` | 200 | `AdminWithdrawal` |
| `POST /admin/withdrawals/:id/fail` | `WithdrawalReasonInput` | 200 | `AdminWithdrawal` |

Tipe body dan query:

```ts
interface AdminListBusinessesQuery extends PaginationQuery {
  search?: string; // nama, slug, atau email pemilik
  plan?: string; // kode paket, mis. BASIC
  subscriptionStatus?: "ACTIVE" | "PAST_DUE";
  active?: "true" | "false";
}

interface SuspendBusinessInput {
  reason: string; // 3–500 karakter
}

interface UnsuspendBusinessInput {
  reason?: string; // 3–500 karakter
}

interface NeedsRefundQuery extends PaginationQuery {
  status?: "open" | "resolved"; // default "open"
}

interface MarkRefundedInput {
  reference: string; // 1–100 karakter
}

interface ListAuditLogsQuery extends PaginationQuery {
  businessId?: string; // UUID
  outletId?: string; // UUID
  userId?: string; // UUID
  entity?: string; // 1–50 karakter
  entityId?: string; // 1–100 karakter
  action?: string; // awalan nama aksi, mis. "payment."
  actorType?: "USER" | "SYSTEM";
  from?: IsoDateTime;
  to?: IsoDateTime;
}

type ActivateSubscriptionInput =
  | {
      mode: "PAID";
      planCode: string; // tidak kosong
      interval: BillingInterval;
      amount: number; // bilangan bulat, > 0, maks 1.000.000.000
      method: "BANK_TRANSFER" | "CASH" | "OTHER";
      paidAt: IsoDateTime; // tidak boleh di masa depan
      reference?: string; // 1–100 karakter
    }
  | {
      mode: "COMPLIMENTARY";
      planCode: string; // tidak kosong
      interval: BillingInterval;
      reason: string; // 3–500 karakter
    };

interface ListBankAccountsQuery extends PaginationQuery {
  status?: BankAccountStatus;
}

interface RejectBankAccountInput {
  reason: string; // 3–500 karakter
}

interface CompleteWithdrawalInput {
  transferReference: string; // 3–100 karakter
}

interface WithdrawalReasonInput {
  reason: string; // 3–500 karakter
}
```

Tipe respons:

```ts
interface UserRef {
  id: string;
  name: string;
  email: string;
}

interface OutletWithBusiness {
  id: string;
  name: string;
  business: Ref;
}

interface AdminDashboard {
  timezone: string;
  businesses: { total: number; active: number; newLast30Days: number };
  subscriptions: {
    byPlan: { plan: string; name: string; active: number; pastDue: number }[];
    pastDue: number;
    expiredLast30Days: number;
  };
  months: {
    month: string;
    subscriptionRevenue: DecimalString;
    onlineSales: DecimalString;
    onlineTransactions: number;
  }[];
  pending: {
    needsRefund: number;
    bankAccountsToVerify: number;
    withdrawalsToProcess: number;
  };
}

interface AdminBusinessListItem {
  id: string;
  name: string;
  slug: string;
  active: boolean;
  suspendedAt: IsoDateTime | null;
  closedAt: IsoDateTime | null;
  createdAt: IsoDateTime;
  owners: UserRef[];
  outletCount: number;
  subscription: {
    status: SubscriptionStatus;
    currentPeriodEnd: IsoDateTime | null;
    plan: PlanRef;
  } | null;
}

interface AdminBusinessDetail {
  id: string;
  name: string;
  slug: string;
  legalName: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  active: boolean;
  suspendedAt: IsoDateTime | null;
  suspendReason: string | null;
  closedAt: IsoDateTime | null;
  createdAt: IsoDateTime;
  members: {
    role: BusinessRole;
    user: { id: string; name: string; email: string; active: boolean };
  }[];
  outlets: {
    id: string;
    name: string;
    code: string;
    timezone: string;
    active: boolean;
    createdAt: IsoDateTime;
  }[];
  subscriptions: {
    id: string;
    status: SubscriptionStatus;
    plan: PlanRef;
    planPrice: { interval: BillingInterval };
    amount: DecimalString;
    discountAmount: DecimalString;
    currentPeriodStart: IsoDateTime | null;
    currentPeriodEnd: IsoDateTime | null;
    cancelledAt: IsoDateTime | null;
    createdAt: IsoDateTime;
    payments: {
      id: string;
      status: SubscriptionPaymentStatus;
      amount: DecimalString;
      provider: string | null;
      paidAt: IsoDateTime | null;
      createdAt: IsoDateTime;
    }[];
  }[];
  entitlement: Entitlement;
}

interface BusinessSuspension {
  id: string;
  name: string;
  active: boolean;
  suspendedAt: IsoDateTime | null;
  suspendReason: string | null;
  closedAt: IsoDateTime | null;
}

interface AdminSubscriptionActivation {
  id: string;
  businessId: string;
  planId: string;
  planPriceId: string;
  status: SubscriptionStatus;
  amount: DecimalString;
  discountAmount: DecimalString;
  currency: string;
  startsAt: IsoDateTime | null;
  currentPeriodStart: IsoDateTime | null;
  currentPeriodEnd: IsoDateTime | null;
  cancelledAt: IsoDateTime | null;
  lastReminderDays: number | null;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
  payment: {
    id: string;
    amount: DecimalString;
    method: string | null;
    paidAt: IsoDateTime | null;
  } | null; // null untuk COMPLIMENTARY
  invoice: InvoiceRef | null; // null untuk COMPLIMENTARY
}

interface NeedsRefundPayment {
  id: string;
  amount: DecimalString;
  method: PaymentMethod;
  provider: string | null;
  providerReference: string | null;
  gatewayMerchantId: string | null;
  notes: string | null;
  refundRequiredAt: IsoDateTime | null;
  refundedAt: IsoDateTime | null;
  refundReference: string | null;
  order: {
    id: string;
    orderNumber: string;
    status: OrderStatus;
    total: DecimalString;
  };
  outlet: OutletWithBusiness;
}

interface AuditLog {
  id: string;
  businessId: string | null;
  outletId: string | null;
  userId: string | null;
  actorType: "USER" | "SYSTEM";
  action: string;
  entity: string;
  entityId: string | null;
  oldValues: unknown;
  newValues: unknown;
  description: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: IsoDateTime;
  user: UserRef | null;
  business: Ref | null;
  outlet: Ref | null;
}

interface SettleResult {
  settled: number;
  debited: number;
}

interface SubscriptionJobResult {
  expired: number;
  pastDue: number;
  reminded: number;
}

interface AdminBankAccount {
  id: string;
  bankName: string;
  accountName: string;
  status: BankAccountStatus;
  verifiedAt: IsoDateTime | null;
  rejectionReason: string | null;
  createdAt: IsoDateTime;
  outlet: OutletWithBusiness;
  accountNumber: string; // nomor lengkap
}

interface AdminWithdrawal {
  id: string;
  outletId: string;
  amount: DecimalString;
  adminFee: DecimalString;
  netAmount: DecimalString;
  status: WithdrawalStatus;
  transferReference: string | null;
  failureReason: string | null;
  requestedAt: IsoDateTime;
  processedAt: IsoDateTime | null;
  completedAt: IsoDateTime | null;
  outlet: OutletWithBusiness;
  requestedBy: UserRef | null;
  bankAccount: { bankName: string; accountName: string; accountNumber: string };
}
```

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
