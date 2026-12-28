# 13 · Database

PostgreSQL diakses lewat **Prisma 7** dengan driver adapter `@prisma/adapter-pg`.

## Diagram relasi

```
User 1 ──── * RefreshToken        (sesi login, per perangkat)
User 1 ──── * OAuthAccount        (akun Google/provider lain yang tertaut)
User 1 ──── * VerificationToken   (token verifikasi email & reset password)
```

Ketiga relasi auth ini memakai `onDelete: Cascade`. Menghapus user otomatis menghapus semua token dan akun OAuth-nya. Relasi model Qrave tidak semuanya Cascade, lihat [Model data Qrave](#model-data-qrave).

## Tabel

### `User`

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | UUID (`@db.Uuid`) | Primary key, dibuat otomatis |
| `email` | String, **unique** | Selalu disimpan dalam huruf kecil (dinormalisasi oleh validasi) |
| `emailVerifiedAt` | DateTime? | `null` = belum terverifikasi. Bertipe tanggal, bukan boolean, supaya juga tercatat **kapan** email diverifikasi |
| `name` | String | |
| `avatarUrl` | String? | URL `https` |
| `passwordHash` | String? | Hash bcrypt. `null` = user tanpa password (Google-only) |
| `active` | Boolean, default `true` | `false` = tidak bisa login, dan semua sesinya mati |
| `role` | `Role`, default `USER` | |
| `deletionRequestedAt` / `deletionScheduledAt` | DateTime? | Hapus akun diminta / jadwal anonimisasi (+30 hari). Terisi = akun tidak bisa dipakai; login membatalkan. Lihat [33](33-hapus-akun-data-pribadi.md) |
| `deletedAt` | DateTime? | Akun sudah dianonimkan (email `deleted-<id>@deleted.invalid`, nama "Pengguna dihapus") |
| `createdAt` / `updatedAt` | DateTime | Otomatis |

### `RefreshToken`

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | cuid | |
| `tokenHash` | String, **unique** | SHA-256 hex dari token (64 karakter). Token aslinya tidak pernah disimpan |
| `familyId` | String, index | Sama untuk semua token hasil rotasi dari satu kali login |
| `userId` | UUID, index | |
| `userAgent` | String? | Dipotong maksimal 512 karakter |
| `ip` | String? | Dari `req.ip` (dipengaruhi `TRUST_PROXY`) |
| `expiresAt` | DateTime | 30 hari sejak token dibuat |
| `revokedAt` | DateTime? | `null` = masih aktif |
| `createdAt` | DateTime | |

Detail cara kerjanya: [04-autentikasi-sesi.md](04-autentikasi-sesi.md).

### `OAuthAccount`

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | cuid | |
| `provider` | `OAuthProvider` | Saat ini hanya `GOOGLE` |
| `providerAccountId` | String | `sub` dari Google, ID yang **tidak pernah berubah** |
| `email` | String? | Email di provider saat akun ditautkan. Hanya informasi |
| `userId` | UUID | |
| `createdAt` / `updatedAt` | DateTime | |

Constraint:
- `@@unique([provider, providerAccountId])`: satu akun Google hanya bisa tertaut ke satu user.
- `@@unique([userId, provider])`: satu user hanya bisa punya satu akun Google. Hapus constraint ini kalau ingin mengizinkan lebih dari satu.

Token akses dan refresh dari Google **tidak disimpan**, karena Google hanya dipakai untuk login, bukan untuk mengakses API Google. Data yang tidak disimpan tidak bisa bocor.

### `VerificationToken`

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | cuid | |
| `type` | `VerificationTokenType` | `EMAIL_VERIFICATION` atau `PASSWORD_RESET` |
| `tokenHash` | String, **unique** | SHA-256 hex |
| `userId` | UUID | |
| `expiresAt` | DateTime | Verifikasi: +24 jam. Reset: +60 menit |
| `usedAt` | DateTime? | Diisi saat dipakai **atau** saat dimatikan karena token baru dibuat |
| `createdAt` | DateTime | Dipakai untuk cooldown kirim ulang (60 detik) |

Index `@@index([userId, type])` mempercepat pencarian token terbaru per user per tipe.

Satu tabel generik untuk dua kegunaan, karena strukturnya identik. Menambah jenis token baru (misalnya untuk ganti email) cukup dengan menambah nilai enum.

## Model data Qrave

Semua model ada di `prisma/schema.prisma`. Bagian ini ringkasan: tujuan tiap model dan kolom pentingnya. Kolom lengkap lihat langsung di schema. Aturan bisnisnya dijelaskan di dokumen domain 21 s.d. 30.

### Diagram relasi (garis besar)

```
User ─┬─ * BusinessMember * ── 1 Business ─┬─ * Outlet ─┬─ * OutletMember * ── User
      │                                    │            ├─ * OutletChargeSetting
      │                                    │            ├─ * OutletCounter
      │                                    │            ├─ * OutletProduct / OutletProductVariant (harga per outlet)
      │                                    │            ├─ * RestaurantTable ── * Order
      │                                    │            ├─ * Order ─┬─ * OrderItem ── * OrderItemModifier
      │                                    │            │           ├─ * KitchenTicket ── * KitchenTicketItem
      │                                    │            │           ├─ * Payment
      │                                    │            │           └─ * CashRefund
      │                                    │            ├─ 1 OutletBalance ── * OutletBalanceTransaction
      │                                    │            ├─ * BankAccount ── * Withdrawal
      │                                    │            └─ * AuditLog
      │                                    ├─ * Category ── * Product ─┬─ * ProductVariant
      │                                    │                           └─ * ProductModifierGroup * ── ModifierGroup
      │                                    ├─ * ModifierGroup ── * ModifierOption
      │                                    ├─ * Subscription ── * SubscriptionPayment ── 0..1 SubscriptionInvoice
      │                                    └─ * SubscriptionInvoice
      │                                                  └── Plan ── * PlanPrice
      └─ * OneTimeCode
```

Aturan umum dari komentar di atas schema:
- Jangan hard delete `Business`, `Outlet`, `Order`, `Payment`. Pakai `active = false`. Relasi `Restrict` (default Prisma) di `Order`, `Payment`, `KitchenTicket`, `CashRefund`, `Subscription`, saldo, rekening, dan penarikan sengaja dibiarkan sebagai pengaman.
- Semua uang bertipe `Decimal(12,2)`. Saldo dan penarikan `Decimal(14,2)`. Persen pajak/service `Decimal(5,2)`.
- Hampir semua ID adalah UUID (`@db.Uuid`).

### Tenant: business, outlet, anggota

| Model | Tujuan | Kolom penting |
|---|---|---|
| `Business` | Tenant utama (satu usaha) | `slug` unique, `active`. `suspendedAt`/`suspendReason` terisi saat disuspend super admin, `closedAt` saat ditutup owner (keduanya `active = false`) |
| `BusinessMember` | Akses level business | `role` (`OWNER`/`ADMIN`), unique `[businessId, userId]` |
| `Outlet` | Cabang dari business | `code` unique per business, `timezone` (default `Asia/Jakarta`, dipakai untuk tanggal bisnis), `active` |
| `OutletMember` | Staf outlet | `role` (`MANAGER`/`CASHIER`/`KITCHEN_STAFF`), unique `[outletId, userId]` |
| `OutletReceiptSetting` | Pengaturan struk per outlet (satu baris, `outletId` = PK) | `header`, `footer`, `paperWidth` (58/80), `taxId`. Lihat [31](31-struk-cetak.md) |
| `OutletChargeSetting` | Pajak & service charge outlet | `taxMode`/`serviceChargeMode` (`NONE`/`INCLUDED`/`ADDED`), `taxRate`, `serviceChargeRate`, `effectiveFrom`, `effectiveUntil` (riwayat setting) |

Staf yang ditambahkan dengan email baru dibuat sebagai `User` tanpa `passwordHash`. Staf membuat password lewat link (token `PASSWORD_RESET`).

### Katalog & harga per outlet

| Model | Tujuan | Kolom penting |
|---|---|---|
| `Category` | Kategori menu, level business | unique `[businessId, name]`, `sortOrder`, `active` |
| `Product` | Produk master, level business | `categoryId` (SetNull bila kategori dihapus), `sku` unique per business (null boleh banyak), `imageKey` (foto, URL disusun dari `MEDIA_BASE_URL`), `active` |
| `ProductVariant` | Varian produk (mis. ukuran) | unique `[productId, name]`, `sortOrder` |
| `OutletProduct` | Harga & ketersediaan produk di satu outlet | `price`, `active`, `soldOutDate` (habis untuk tanggal bisnis itu, besoknya otomatis tersedia), `trackStock` + `stockQty` (CHECK ≥ 0), unique `[outletId, productId]` |
| `OutletProductVariant` | Harga varian di satu outlet | `price` **absolut** (menggantikan `OutletProduct.price`), `soldOutDate`, `trackStock` + `stockQty`, unique `[outletId, variantId]` |
| `StockMovement` | Riwayat stok, append-only | `type` (`SALE`/`RETURN`/`RESTOCK`/`WASTE`/`CORRECTION`), `quantity` (bertanda), `balanceAfter`, `reason`, `orderId`, `createdById`. Lihat [37](37-stok.md) |
| `ModifierGroup` | Grup tambahan (mis. level gula) | `minSelection`, `maxSelection`, `required` |
| `ModifierOption` | Opsi dalam grup | `priceAdjustment` (sama untuk semua outlet) |
| `ProductModifierGroup` | Grup modifier yang terpasang di produk | unique `[productId, modifierGroupId]`, `sortOrder` |

### Meja, order & item

| Model | Tujuan | Kolom penting |
|---|---|---|
| `RestaurantTable` | Meja outlet | `qrToken` unique (isi QR), unique `[outletId, name]`, `active` |
| `Order` | Pesanan | `orderNumber` unique per outlet, `source` (`QR`/`POS`), `orderType`, `status`, `subtotal`, snapshot pajak & service charge (`taxMode`, `taxRate`, `taxAmount`, dan seterusnya), `total`, `refundedAmount` (total refund tunai), `receiptPrintCount` (berapa kali struk lunas dicetak), diskon manual (`discountType` `AMOUNT`/`PERCENT`, `discountRate`, `discountReason`, `discountedById`) |
| `OrderItem` | Baris pesanan | Snapshot `productName`/`variantName`, `unitPrice` (= harga dasar + total `priceAdjustment`), `subtotal` (= `unitPrice` × `quantity`), `unavailableAt` (dapur menandai tidak bisa dibuat), `voidedAt` + `cashRefundId` (sudah direfund tunai) |
| `OrderItemModifier` | Modifier yang dipilih | Snapshot `name` dan `priceAdjustment` |

Order dari QR dibuat `PENDING_PAYMENT` (wajib bayar dulu). Order dari POS langsung `PLACED` (bayar belakangan). Snapshot dipakai supaya histori order tidak berubah saat katalog atau pajak diubah.

### Dapur

| Model | Tujuan | Kolom penting |
|---|---|---|
| `KitchenTicket` | Tiket dapur per order | `ticketNumber` unique per outlet, `status` (`PENDING`/`IN_PROGRESS`/`READY`/`CANCELLED`), `sentAt`, `completedAt` |
| `KitchenTicketItem` | Item di tiket | `orderItemId`, `quantity`, `status` |

### Pembayaran & refund tunai

| Model | Tujuan | Kolom penting |
|---|---|---|
| `Payment` | Pembayaran order (kasir atau gateway) | `method`, `status`, `amount`, `cashReceived`/`changeAmount` (tunai), `provider` + `providerReference` (unique, untuk idempotensi webhook), `checkoutToken`/`checkoutUrl` (Snap), `refundRequiredAt` (uang online masuk untuk order yang sudah lunas/batal, harus dikembalikan manual), `refundedAt`, `refundReference` |
| `CashShift` | Shift kasir (satu laci per outlet, maksimal satu `OPEN`) | `openingCash`, `expectedCash`/`countedCash`/`difference` saat tutup, `openedById`/`closedById`. Lihat [32](32-shift-kasir.md) |
| `CashMovement` | Kas masuk/keluar di luar penjualan | `shiftId`, `type` (`CASH_IN`/`CASH_OUT`), `amount`, `reason` |
| `CashRefund` | Uang dikembalikan tunai dari laci kasir untuk item yang batal setelah lunas | `amount`, `reason`, `items` (lewat `OrderItem.cashRefundId`). Pembayaran aslinya tetap `PAID`, saldo online outlet tidak berubah |

### Paket & langganan

| Model | Tujuan | Kolom penting |
|---|---|---|
| `Plan` | Paket (FREE, BASIC, PRO) | `code` unique, `maxOutlets`/`maxUsers` (null = tanpa batas), `features` (JSON flag fitur) |
| `PlanPrice` | Harga paket per interval | unique `[planId, interval]` (`MONTHLY`/`YEARLY`), `amount`, `discountAmount` |
| `Subscription` | Langganan business | `status` (`PENDING`/`ACTIVE`/`PAST_DUE`/`EXPIRED`/`CANCELLED`), snapshot `amount`, `currentPeriodStart`/`currentPeriodEnd`, `lastReminderDays` (pengingat 7/3/1 hari terakhir yang terkirim) |
| `SubscriptionPayment` | Pembayaran langganan (gateway, atau `manual` oleh super admin) | `status`, `provider` + `providerReference` (unique: idempotensi webhook, referensi transfer manual), `method` (manual), `paidAt`, `expiresAt` |
| `SubscriptionInvoice` | Invoice per pembayaran lunas, append-only | `number` unique (`INV/YYYY/MM/NNNNN`), `paymentId` unique, snapshot penerbit / ditagihkan ke / paket & periode / harga (`subtotal`, `discountAmount`, `taxAmount` = 0, `total`) / pembayaran. Lihat [22 · Invoice](22-paket-langganan.md#invoice-langganan) |
| `InvoiceCounter` | Nomor urut invoice per bulan (WIB) | `period` (`"2026-12"`) primary key, `lastValue` |

Isi `Plan` dan `PlanPrice` berasal dari `PLAN_DEFINITIONS` di `src/modules/plan/plan.constants.ts`, ditulis oleh seed.

### Saldo, rekening & penarikan

| Model | Tujuan | Kolom penting |
|---|---|---|
| `OutletBalance` | Saldo internal outlet (bukan bukti dana di rekening Qrave) | `outletId` unique, `availableBalance`, `pendingBalance` |
| `OutletBalanceTransaction` | Ledger saldo, **append-only** | `type` (`PAYMENT_CREDIT`, `REFUND_DEBIT`, `WITHDRAWAL_DEBIT`, `WITHDRAWAL_REVERSAL`, `ADJUSTMENT`), `status`, `amount`, `paymentId`/`withdrawalId`, `availableAt` (kapan kredit boleh pindah ke saldo tersedia) |
| `BankAccount` | Rekening pencairan outlet | `accountNumber` **dienkripsi** di application layer dan di-mask di API, `status` (`PENDING_VERIFICATION`/`VERIFIED`/`REJECTED`/`INACTIVE`), `verifiedAt`, `rejectionReason`. Ganti rekening = row baru, yang lama jadi `INACTIVE` |
| `Withdrawal` | Penarikan saldo ke rekening | `amount` (gross), `adminFee`, `netAmount`, `status` (`PENDING`/`PROCESSING`/`COMPLETED`/`REJECTED`/`FAILED`), `requestedById`, `transferReference`, `failureReason`, unique `[provider, gatewayWithdrawalId]` |

### Keamanan, audit & counter

| Model | Tujuan | Kolom penting |
|---|---|---|
| `OneTimeCode` | Kode OTP 6 digit untuk aksi sensitif | `purpose` (`WITHDRAWAL`/`BANK_ACCOUNT`), `codeHash` (kode asli tidak disimpan), `attempts`, `expiresAt`, `usedAt` |
| `AuditLog` | Jejak perubahan, **append-only** | `businessId`/`outletId`/`userId` (SetNull), `actorType` (`USER`/`SYSTEM`), `action`, `entity`, `entityId`, `oldValues`/`newValues` (JSON), `ipAddress`, `userAgent` |
| `IdempotencyKey` | Respons tersimpan untuk header `Idempotency-Key` (order, pembayaran, refund tunai) | unique `[scope, key]`, `requestHash` (sha256 isi request), `response` (JSON), `createdAt`. Baris dibuat di transaksi yang sama dengan datanya; dihapus job setelah 7 hari. Lihat [10](10-referensi-api.md#header-idempotency-key-aman-dikirim-ulang) |
| `OutletCounter` | Nomor urut order & tiket dapur per outlet per tanggal bisnis | unique `[outletId, type, date]`, `lastValue`. Dinaikkan dengan `INSERT ... ON CONFLICT DO UPDATE ... RETURNING` di dalam transaction (`src/lib/counter.ts`), hasilnya mis. `ORD-261130-0007` |

## Constraint di migration SQL (tidak ada di schema)

Prisma schema tidak bisa menulis partial unique index dan CHECK constraint. Aturan ini ditulis manual di `migration.sql`. Karena tidak ada di `schema.prisma`, **jangan hapus** saat membuat migrasi baru, dan ingat bahwa `prisma db push` tidak membuatnya.

| Nama | Isi | Migrasi | Kenapa |
|---|---|---|---|
| `Payment_orderId_paid_key` | Unique `("orderId") WHERE "status" = 'PAID'` | `qrave_core_schema` | 1 order hanya boleh punya 1 pembayaran `PAID`. Pengaman kedua selain cek + lock di service |
| `OutletBalanceTransaction_paymentId_type_key` | Unique `("paymentId", "type") WHERE "paymentId" IS NOT NULL` | `qrave_core_schema` | 1 pembayaran hanya dikreditkan/didebit sekali per type. Notifikasi webhook ganda tidak menggandakan saldo |
| `BankAccount_outletId_default_key` | Unique `("outletId") WHERE "isDefault" = true` | `qrave_core_schema` | 1 rekening default per outlet. Kolom `isDefault` saat ini tidak dipakai kode |
| `Subscription_businessId_active_key` | Unique `("businessId") WHERE "status" IN ('ACTIVE', 'PAST_DUE')` | `qrave_core_schema` | 1 langganan berjalan per business. Karena itu `startSubscription` meng-`CANCELLED` langganan lama **dulu**, baru membuat yang baru |
| `OutletBalance_availableBalance_nonnegative`, `OutletBalance_pendingBalance_nonnegative` | `CHECK (... >= 0)` | `qrave_core_schema` | Saldo tidak boleh minus. Pengaman kedua selain row locking (`SELECT ... FOR UPDATE`) di service |
| `BankAccount_outletId_active_key` | Unique `("outletId") WHERE "status" IN ('PENDING_VERIFICATION', 'VERIFIED')` | `withdrawal_otp` | 1 rekening aktif per outlet |
| `Withdrawal_outletId_active_key` | Unique `("outletId") WHERE "status" IN ('PENDING', 'PROCESSING')` | `withdrawal_otp` | 1 penarikan berjalan per outlet |
| `CashShift_one_open_per_outlet` | Unique `("outletId") WHERE "status" = 'OPEN'` | `cash_shift_discount` | 1 shift buka per outlet. Dua kasir yang membuka bersamaan → yang kedua `409 shift_already_open` |
| `CashShift_openingCash_check`, `CashMovement_amount_check`, `Order_discountRate_check` | `CHECK` modal ≥ 0, kas masuk/keluar > 0, diskon persen 0–100 | `cash_shift_discount` | Pengaman kedua selain validasi Zod |

Pelanggaran index ini muncul sebagai `409 conflict` (Prisma `P2002`) kalau lolos dari cek di service.

SQL manual lain:
- `admin_panel` berisi backfill: `UPDATE "Payment" SET "refundRequiredAt" = "updatedAt" WHERE "notes" LIKE 'NEEDS_REFUND%'`. Sebelumnya kasus "perlu refund" hanya ditandai di `notes`.
- Row lock memakai raw SQL di repository (`SELECT ... FOR UPDATE` pada `Business`, `Outlet`, `Order`, `OutletBalance`, `KitchenTicket`, `SubscriptionPayment`), serta `FOR SHARE`/`FOR UPDATE` pada `CashShift` (lihat [32](32-shift-kasir.md#keamanan-data-saat-paralel)). Ini bukan migrasi, tapi bagian dari cara data dijaga tetap konsisten.

## Enum

| Enum | Nilai |
|---|---|
| `Role` | `SUPER_ADMIN`, `USER` |
| `OAuthProvider` | `GOOGLE` |
| `VerificationTokenType` | `EMAIL_VERIFICATION`, `PASSWORD_RESET` |
| `BusinessRole` | `OWNER`, `ADMIN` |
| `OutletRole` | `MANAGER`, `CASHIER`, `KITCHEN_STAFF` |
| `ChargeMode` | `NONE`, `INCLUDED`, `ADDED` |
| `OrderType` | `DINE_IN`, `TAKEAWAY` |
| `OrderSource` | `QR`, `POS` |
| `OrderStatus` | `PENDING_PAYMENT`, `PLACED`, `IN_PREPARATION`, `READY`, `SERVED`, `COMPLETED`, `CANCELLED` |
| `KitchenTicketStatus`, `KitchenTicketItemStatus` | `PENDING`, `IN_PROGRESS`, `READY`, `CANCELLED` |
| `PaymentMethod` | `CASH`, `QRIS`, `VIRTUAL_ACCOUNT`, `E_WALLET`, `DEBIT_CARD`, `CREDIT_CARD`, `BANK_TRANSFER`, `OTHER` |
| `PaymentStatus` | `PENDING`, `PAID`, `FAILED`, `EXPIRED`, `CANCELLED`, `REFUNDED` |
| `BillingInterval` | `MONTHLY`, `YEARLY` |
| `SubscriptionStatus` | `PENDING`, `ACTIVE`, `PAST_DUE`, `EXPIRED`, `CANCELLED` |
| `SubscriptionPaymentStatus` | `PENDING`, `PAID`, `FAILED`, `EXPIRED`, `REFUNDED` |
| `BalanceTransactionType` | `PAYMENT_CREDIT`, `REFUND_DEBIT`, `WITHDRAWAL_DEBIT`, `WITHDRAWAL_REVERSAL`, `ADJUSTMENT` |
| `BalanceTransactionStatus` | `PENDING`, `COMPLETED`, `FAILED`, `REVERSED` |
| `WithdrawalStatus` | `PENDING`, `PROCESSING`, `COMPLETED`, `REJECTED`, `FAILED` |
| `BankAccountStatus` | `PENDING_VERIFICATION`, `VERIFIED`, `REJECTED`, `INACTIVE` |
| `OtpPurpose` | `WITHDRAWAL`, `BANK_ACCOUNT` |
| `ActorType` | `USER`, `SYSTEM` |
| `CounterType` | `ORDER`, `KITCHEN_TICKET` |

## Prisma 7: hal yang berbeda dari versi sebelumnya

| Hal | Prisma 7 |
|---|---|
| URL database | Ditulis di `prisma.config.ts`, **bukan** di `schema.prisma` |
| Generator | `provider = "prisma-client"` dengan `output` wajib. Client di-import dari `src/generated/prisma/client`, bukan dari `@prisma/client` |
| Driver | Wajib driver adapter (`new PrismaPg({ connectionString })`) |
| `migrate dev` | **Tidak** otomatis menjalankan `generate`. Script `db:migrate` sudah menggabungkan keduanya |
| `.env` | Tidak dimuat otomatis oleh CLI. `prisma.config.ts` meng-import `dotenv/config` |
| Versi | `prisma` (CLI) dan `@prisma/client` **harus** versi yang sama |

## Alur kerja migrasi

### Development

1. Ubah `prisma/schema.prisma`.
2. Jalankan:
   ```bash
   npm run db:migrate
   ```
   Prisma akan meminta nama migrasi (atau berikan dengan `npx prisma migrate dev --name nama_perubahan`), membuat folder `prisma/migrations/<timestamp>_<nama>/migration.sql`, menerapkannya, lalu menjalankan `generate`.
3. Commit folder migrasi tersebut.

### Production

```bash
npm run db:deploy
```

Hanya menerapkan migrasi yang belum diterapkan. Tidak membuat migrasi baru dan tidak pernah mereset data.

### Aturan penting

- **Jangan mengedit atau me-rename migrasi yang sudah diterapkan.** Nama folder dan checksum isinya tercatat di tabel `_prisma_migrations`. Kalau diubah, Prisma menganggapnya migrasi baru atau mendeteksi perubahan, lalu meminta reset. Contoh nyata di project ini: migrasi `20261121075427_add_user_rolenpx` memiliki typo (`npx` ikut tertulis di nama), dan sengaja **dibiarkan** apa adanya.
- **Jangan menghapus tabel `_prisma_migrations`.**
- **`migrate status` hanya memeriksa** apakah semua file migrasi sudah diterapkan. Perintah ini **tidak** membandingkan skema dengan isi database. Untuk mendeteksi perbedaan (*drift*):
  ```bash
  npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script
  ```
  Hasil `-- This is an empty migration.` berarti database sinkron dengan skema.
- **Hati-hati saat menghapus field.** Menghapus field dari skema menghasilkan `DROP COLUMN`, dan datanya hilang. Selalu baca `migration.sql` sebelum menerapkannya ke data penting.

### Mengganti nama nilai enum tanpa kehilangan data

Kalau nilai enum diganti langsung di skema, Prisma membuat migrasi "hapus nilai lama, tambah nilai baru". Migrasi itu gagal kalau masih ada baris yang memakai nilai lama. Cara yang benar (pernah dipakai untuk `GUEST` → `USER`):

1. Ubah nama di `schema.prisma`, termasuk `@default(...)` kalau ada.
2. Buat migrasi **tanpa** menjalankannya:
   ```bash
   npx prisma migrate dev --create-only --name rename_x_to_y
   ```
3. Ganti seluruh isi `migration.sql` dengan:
   ```sql
   ALTER TYPE "Role" RENAME VALUE 'GUEST' TO 'USER';
   ALTER TABLE "User" ALTER COLUMN "role" SET DEFAULT 'USER';
   ```
4. Jalankan `npm run db:migrate`.

## Riwayat migrasi

| Migrasi | Isi |
|---|---|
| `20261121055121_init` | Tabel `User` (dengan `username`) dan `RefreshToken` |
| `20261121074456_add_email_oauth` | Email menjadi identitas utama, `passwordHash` opsional, tabel `OAuthAccount` |
| `20261121075427_add_user_rolenpx` | Mengembalikan kolom `role` (nama folder mengandung typo, sengaja dibiarkan) |
| `20261121134847_refresh_token_family` | `familyId`, `userAgent`, `ip` di `RefreshToken` |
| `20261122034529_verification_token` | Tabel `VerificationToken` dan enum-nya |
| `20261122112116_rename_guest_to_user` | Rename nilai enum `GUEST` → `USER` |
| `20261130000000_qrave_core_schema` | Seluruh model inti Qrave (tenant, katalog, meja, order, dapur, payment, langganan, saldo, rekening, penarikan, audit, counter) plus partial unique index dan CHECK saldo yang ditulis manual |
| `20261202025318_payment_checkout` | `checkoutToken` dan `checkoutUrl` di `Payment` (Snap) |
| `20261202064805_balance_available_at` | `availableAt` di `OutletBalanceTransaction` (masa tahan dana) |
| `20261202071032_balance_settlement_index` | Index `[status, availableAt]` untuk job settlement |
| `20261202080341_withdrawal_otp` | Enum `OtpPurpose`, tabel `OneTimeCode`, kolom verifikasi rekening dan `requestedById`/`transferReference` penarikan, partial unique index 1 rekening aktif dan 1 penarikan berjalan per outlet |
| `20261204031726_subscription_lifecycle` | `lastReminderDays` di `Subscription` dan index `[status, currentPeriodEnd]` |
| `20261204063127_payment_report_index` | Index `[outletId, status, paidAt]` di `Payment` untuk laporan |
| `20261204064900_admin_panel` | `refundRequiredAt`, `refundedAt`, `refundReference` di `Payment`, index audit log dan antrean refund, backfill dari `notes` |
| `20261204074419_sold_out_cash_refund` | Tabel `CashRefund`, `refundedAmount` di `Order`, `unavailableAt`/`voidedAt`/`cashRefundId` di `OrderItem`, `soldOutDate` di `OutletProduct` |
| `20261204092640_variant_sold_out` | `soldOutDate` di `OutletProductVariant` |
| `20261207083356_idempotency_key` | Tabel `IdempotencyKey` |
| `20261207091449_receipt` | Tabel `OutletReceiptSetting`, kolom `receiptPrintCount` di `Order` |
| `20261208032634_cash_shift_discount` | Tabel `CashShift` dan `CashMovement`, `shiftId`/`refundShiftId` di `Payment`, `shiftId` di `CashRefund`, kolom diskon manual di `Order`, plus partial unique dan CHECK di bawah |
| `20261208044636_business_suspend` | Kolom `suspendedAt` dan `suspendReason` di `Business` |
| `20261208062044_account_deletion` | `deletionRequestedAt`/`deletionScheduledAt`/`deletedAt` (+ index) di `User`, `closedAt` di `Business` + CHECK `Business_closed_inactive_check`, `OtpPurpose` `ACCOUNT_DELETION` & `BUSINESS_CLOSE` |
| `20261208100000_order_outlet_created_index` | Index `Order(outletId, createdAt)` untuk daftar order kasir tanpa filter status (temuan [load test](34-load-test.md)) |
| `20261210084721_subscription_invoice` | Tabel `SubscriptionInvoice` dan `InvoiceCounter`, kolom `method` di `SubscriptionPayment` |
| `20261218000000_piti_sub_merchants` | Tabel `PitiSubMerchant` |
| `20261228000000_payment_gateway_merchant` | `gatewayMerchantId` di `Payment` (mitra penerima dana) |
| `20261228100000_finished_goods_stock` | Tabel `StockMovement`, `trackStock`/`stockQty` di `OutletProduct` dan `OutletProductVariant` (+ CHECK ≥ 0), `stockHeld` di `OrderItem`, index `Order(status, updatedAt)` |
| `20261228110000_low_stock_threshold` | `lowStockThreshold` di `OutletProduct` dan `OutletProductVariant` |
| `20261209120000_product_image_key` | `Product.imageUrl` (URL bebas) diganti `imageKey` (key file foto di storage). Lihat [23 · Foto produk](23-katalog-menu.md#foto-produk) |

### Jangan lupa `prisma generate`

Prisma Client di-generate ke `src/generated/prisma` (lihat `output` di generator). Folder ini hasil generate, bukan kode yang ditulis tangan. Setelah menerapkan migrasi, jalankan:

```bash
npx prisma generate
```

- `npm run db:migrate` sudah menjalankan `generate` sendiri.
- `npm run db:deploy` (`prisma migrate deploy`) dan `npx prisma migrate dev` **tidak**. Tanpa `generate`, TypeScript tidak mengenal model atau kolom baru, dan aplikasi bisa error saat berjalan.
- `npm install` menjalankan `prisma generate` lewat script `postinstall`.

Project baru yang memakai starter ini bisa mempertahankan riwayat migrasi ini, atau, **sebelum** ada data production, menyederhanakannya menjadi satu migrasi awal: hapus folder `prisma/migrations`, lalu jalankan `npx prisma migrate dev --name init` pada database kosong.

## Seed

`prisma/seed.ts` membuat super admin dari env `SEED_SUPERADMIN_EMAIL`, `SEED_SUPERADMIN_PASSWORD`, dan `SEED_SUPERADMIN_NAME`. Setelah itu seed menulis paket dan harganya (`seedPlans`, dari `PLAN_DEFINITIONS`) dengan upsert berdasarkan `Plan.code` dan `[planId, interval]`. Paket FREE **wajib** ada: business baru otomatis memakai paket FREE, dan tanpa seed muncul error `Plan FREE belum di-seed`.

```bash
npm run db:seed
```

Seed juga dijalankan otomatis oleh `npm run db:reset` (`prisma migrate reset`), sesuai `migrations.seed` di `prisma.config.ts`.

**Idempotent**, jadi aman dijalankan berkali-kali:

| Kondisi | Hasil |
|---|---|
| User dengan email itu belum ada | Dibuat sebagai `SUPER_ADMIN`, email langsung terverifikasi |
| Sudah ada | Role dipastikan `SUPER_ADMIN` dan `active = true`. **Password tidak ditimpa** |

Password tidak ditimpa supaya kalau admin sudah mengganti password-nya, menjalankan seed tidak mengembalikannya ke password lama.

Kalau env seed tidak valid, seed berhenti dengan pesan `Env seed tidak valid:` beserta daftar field yang bermasalah.

## Melihat data

- `npm run db:studio`: Prisma Studio di browser.
- DBeaver, pgAdmin, atau klien PostgreSQL lain. Nama tabel mengikuti nama model **persis**, termasuk huruf besarnya, jadi di SQL manual wajib diberi tanda kutip:
  ```sql
  SELECT * FROM "User";
  SELECT * FROM "RefreshToken" WHERE "revokedAt" IS NULL;
  ```

Jangan membuat atau mengubah struktur tabel secara manual lewat DBeaver. Selalu lewat migrasi Prisma, supaya riwayat migrasi tetap sinkron.

## Pembersihan data

Yang otomatis (job terjadwal, lihat [30-job-terjadwal.md](30-job-terjadwal.md)):

- `IdempotencyKey` lebih dari 7 hari dihapus.
- `RefreshToken` yang kedaluwarsa/dicabut lebih dari 30 hari dihapus.
- `Order.customerName` serta `AuditLog.ipAddress`/`userAgent` lebih dari 365 hari dikosongkan.
- Akun yang masa tunggu hapusnya habis dianonimkan.

Detail tiga yang terakhir: [33 · Hapus Akun & Data Pribadi](33-hapus-akun-data-pribadi.md). Untuk tabel di bawah, jalankan secara berkala (cron, scheduled job):

```sql
DELETE FROM "RefreshToken"
WHERE "expiresAt" < now() OR "revokedAt" < now() - interval '7 days';

DELETE FROM "VerificationToken"
WHERE "expiresAt" < now() - interval '1 day';

DELETE FROM "User"
WHERE "emailVerifiedAt" IS NULL AND "passwordHash" IS NOT NULL
  AND "createdAt" < now() - interval '7 days'
  AND NOT EXISTS (SELECT 1 FROM "OAuthAccount" o WHERE o."userId" = "User"."id");
```

Query terakhir menghapus akun yang tidak pernah menyelesaikan verifikasi. Akun yang dibuat penyerang dengan email orang lain juga ikut terhapus. Akun staf yang belum membuat password (`passwordHash` null) tidak ikut terhapus oleh query ini.

Kode OTP lama juga bisa dibersihkan:

```sql
DELETE FROM "OneTimeCode" WHERE "expiresAt" < now() - interval '1 day';
```

Jangan pernah menghapus isi `OutletBalanceTransaction` dan `AuditLog`. Keduanya append-only. Satu-satunya pengecualian di `AuditLog` adalah kewajiban data pribadi: IP/user agent dikosongkan dan email user yang dihapus diganti `[dihapus]`; barisnya sendiri tidak pernah dihapus.

## Database untuk test

Test memakai database terpisah (`starter_db_test`) yang **dikosongkan sebelum setiap test**. Lihat [15-testing.md](15-testing.md).
