# 25 · Pembayaran Gateway

## Gambaran besar

Pembayaran online (langganan paket dan order QR pelanggan) lewat **satu akun payment gateway milik Qrave**. Kode gateway dibungkus adapter di `src/lib/payment-gateway/`, sehingga service (billing, payment, webhook) tidak pernah memakai istilah khas Midtrans atau DOKU.

| Hal | Aturan |
|---|---|
| Gateway yang tersedia | `midtrans` (Snap), `doku` (DOKU Checkout), dan `piti` (Piti by Layerbeat) |
| Gateway untuk checkout **baru** | Env `PAYMENT_GATEWAY` (default `midtrans`), bisa dipisah per jenis: `PAYMENT_GATEWAY_SUBSCRIPTION` (langganan) dan `PAYMENT_GATEWAY_ORDER` (order QR, termasuk `none` = bayar online dimatikan) |
| Gateway untuk transaksi **lama** | Kolom `provider` di record pembayaran |
| Reference di gateway | `SUB-<id SubscriptionPayment>` atau `PAY-<id Payment>` |
| Status pembayaran | **Selalu diambil ulang dari API gateway**, tidak dipercaya dari body webhook |
| Webhook | Satu URL per gateway: `/api/v1/webhooks/midtrans`, `/api/v1/webhooks/doku`, `/api/v1/webhooks/piti` |

## Status integrasi

- Midtrans adalah gateway default.
- Adapter DOKU Checkout sudah diuji di sandbox.
- Adapter Piti diuji dengan mock sesuai dokumentasi Piti (`tests/piti.test.ts`); uji di mode test Piti sungguhan menyusul.
- DOKU Sub Account (dana terpisah per outlet) **belum** diimplementasikan. Dana Midtrans dan DOKU masuk ke akun Qrave, lalu dicatat sebagai saldo outlet; dana order lewat Piti langsung ke mitra. Lihat [26 · Saldo & Penarikan](26-saldo-penarikan.md).

## Adapter

### Interface `PaymentGateway`

Didefinisikan di `src/lib/payment-gateway/types.ts`.

| Anggota | Fungsi |
|---|---|
| `name` | Nama gateway. Disimpan di kolom `provider` dan dipakai di URL webhook (`/webhooks/<name>`) |
| `isConfigured()` | `true` bila env kredensial gateway terisi |
| `createCheckout(input)` | Membuat checkout. Hasil: `{ token, url }`. `token` = token popup Snap, `null` bila gateway hanya punya URL |
| `getStatus(reference)` | Status transaksi dalam "bahasa Qrave". `null` = transaksi belum ada di gateway |
| `cancel(reference)` | Membatalkan transaksi yang masih pending. Tidak ada transaksi → diam saja |
| `parseNotification(req)` | Validasi body + verifikasi signature webhook, lalu mengembalikan reference. Body tidak valid → 400, signature salah → 401 |

Status Qrave (`GatewayStatus`): `PENDING`, `PAID`, `FAILED`, `EXPIRED`, `REFUNDED`.

Hasil `getStatus`:

```json
{ "status": "PAID", "grossAmount": "23100.00", "transactionId": "trx-123", "method": "QRIS" }
```

`transactionId` disimpan ke kolom `providerReference`. `method` bernilai `null` bila gateway tidak memberi tahu.

### Memilih gateway

| Fungsi | Dipakai untuk | Gateway |
|---|---|---|
| `getActiveGateway("subscription")` | Checkout langganan baru | `PAYMENT_GATEWAY_SUBSCRIPTION`, kosong = `PAYMENT_GATEWAY` |
| `getActiveGateway("order")` | Checkout order QR baru | `PAYMENT_GATEWAY_ORDER`, kosong = `PAYMENT_GATEWAY`. `none` → `503 payment_gateway_unavailable` |
| `isCheckoutAvailable("order")` | Flag `onlinePayment` di `GET /public/tables/:qrToken` | Dipakai `isOrderPaymentAvailable(businessId)`: gateway order aktif, kredensial terisi, dan (Piti) business punya mitra `live` |
| `getGateway(payment.provider)` | Sinkron status, cancel, webhook | Gateway tempat transaksi itu dibuat |

Kenapa dipisah: langganan adalah uang Qrave, sedangkan order QR adalah uang restoran. Akun gateway Qrave yang didaftarkan untuk jenis usaha langganan (mis. Piti, MCC 5968) tidak dipakai untuk menampung penjualan makanan restoran. Untuk `piti`, order hanya bisa dibayar online bila business punya mitra `live` (lihat [Pembayaran order atas nama mitra](#pembayaran-order-atas-nama-mitra)). Konfigurasi yang disarankan sampai alur mitra sudah dicoba dengan transaksi sungguhan:

```
PAYMENT_GATEWAY_SUBSCRIPTION=piti
PAYMENT_GATEWAY_ORDER=none
```

Pelanggan tetap bisa memesan lewat QR dan membayar di kasir. Mematikan order online tidak memengaruhi transaksi online yang sudah ada: status, webhook, dan refund-nya tetap diproses gateway di kolom `provider`.

Akibatnya, setelah `PAYMENT_GATEWAY` diganti, transaksi lama tetap dicek ke gateway lamanya. Gateway baru cukup didaftarkan di objek `gateways` di `src/lib/payment-gateway/index.ts`.

### Reference

`src/lib/payment-gateway/reference.ts`. Prefix menentukan siapa yang memproses webhook, sama untuk semua gateway.

| Prefix | Jenis | Diproses oleh |
|---|---|---|
| `SUB-` | Pembayaran langganan | `billing.service` → `applyGatewayResult`. Lihat [22 · Paket & Langganan](22-paket-langganan.md) |
| `PAY-` | Pembayaran order QR | `payment.service` → `applyOrderGatewayResult` |

### Error

| HTTP | Kode | Kapan |
|---|---|---|
| 503 | `payment_gateway_unavailable` | Gateway tidak dikenal, atau env kredensialnya kosong |
| 502 | `payment_gateway_error` | Request ke gateway gagal atau respons tidak sesuai. Detailnya hanya dicatat di log |

## Midtrans

`src/lib/payment-gateway/midtrans.ts`. Snap + Status API lewat `fetch`, tanpa SDK.

| Env | Fungsi |
|---|---|
| `MIDTRANS_SERVER_KEY` | Server key. Kosong = gateway tidak aktif |
| `MIDTRANS_IS_PRODUCTION` | `true` = URL production, selain itu sandbox |

Auth: Basic, `base64("<server key>:")`.

| Operasi | Request ke Midtrans |
|---|---|
| Checkout | `POST /snap/v1/transactions`. `order_id` = reference, satu `item_details` (nama dipotong 50 karakter), `expiry` dan `page_expiry` = `expiryMinutes` |
| Status | `GET /v2/<reference>/status`. 404 → `null` |
| Cancel | `POST /v2/<reference>/cancel`. 404 (pembeli belum memilih metode) → dianggap selesai |

### Signature webhook

```
signature_key = SHA512(order_id + status_code + gross_amount + ServerKey)   (hex)
```

Dibandingkan dengan `timingSafeEqual`. Body wajib punya `order_id`, `status_code`, `gross_amount`, `signature_key`. Field lain diabaikan.

### Pemetaan status

| `transaction_status` | Status Qrave |
|---|---|
| `capture` + `fraud_status` `accept` atau kosong | `PAID` |
| `capture` + `fraud_status` `challenge` | `PENDING` |
| `capture` + `fraud_status` lain | `FAILED` |
| `settlement` | `PAID` |
| `pending` | `PENDING` |
| `expire` | `EXPIRED` |
| `refund`, `partial_refund`, `chargeback`, `partial_chargeback` | `REFUNDED` |
| lainnya (`deny`, `cancel`, `failure`) | `FAILED` |

### Pemetaan metode

| `payment_type` | `PaymentMethod` |
|---|---|
| `qris` | `QRIS` |
| `gopay`, `shopeepay` | `E_WALLET` |
| `bank_transfer`, `echannel`, `permata` | `VIRTUAL_ACCOUNT` |
| `credit_card` | `CREDIT_CARD` |

## DOKU Checkout

`src/lib/payment-gateway/doku.ts`. DOKU Checkout (API non-SNAP) lewat `fetch`, tanpa SDK.

| Env | Fungsi |
|---|---|
| `DOKU_CLIENT_ID`, `DOKU_SECRET_KEY` | Kredensial dari Back Office DOKU → API Keys. Salah satu kosong = gateway tidak aktif |
| `DOKU_IS_PRODUCTION` | `true` = `api.doku.com`, selain itu `api-sandbox.doku.com` |

| Operasi | Request ke DOKU |
|---|---|
| Checkout | `POST /checkout/v1/payment`. `payment.payment_due_date` = `expiryMinutes`. Hasil hanya URL, `token` = `null` |
| Status | `GET /orders/v1/status/<invoice_number>`. 404 → `null` |
| Cancel | Tidak ada API. `cancel()` tidak melakukan apa-apa |

### Signature

Setiap request (keluar dan webhook masuk) ditandatangani HMAC-SHA256 dengan secret key:

```
Client-Id:<client id>
Request-Id:<uuid>
Request-Timestamp:<UTC tanpa milidetik, mis. 2026-12-03T07:15:00Z>
Request-Target:<path, mis. /checkout/v1/payment>
Digest:<base64(SHA256(body))>        ← hanya bila ada body

Header Signature = "HMACSHA256=" + base64(HMAC-SHA256(secretKey, baris-baris di atas dipisah \n))
```

Body yang ditandatangani harus **byte demi byte sama** dengan yang dikirim.

### `invoice_number`

DOKU membatasi `invoice_number` maksimal 30 karakter tanpa simbol (bila kartu kredit aktif). Reference `PAY-<uuid>` panjangnya 40 karakter, jadi UUID dipadatkan ke base36:

```
PAY-0f8f...-...  ⇄  "PAY" + 25 karakter base36 (huruf besar & angka) = 28 karakter
```

`toInvoiceNumber` dan `fromInvoiceNumber` saling membalik. Invoice yang bukan buatan Qrave (mis. tes dari dashboard DOKU) menghasilkan `null` dari `fromInvoiceNumber`.

### Pemetaan status

| `transaction.status` | Status Qrave |
|---|---|
| `SUCCESS` | `PAID` |
| `EXPIRED` | `EXPIRED` |
| `REFUNDED`, `PARTIAL_REFUNDED`, `VOIDED` | `REFUNDED` |
| lainnya (`PENDING`, `FAILED`, `TIMEOUT`, `REDIRECT`) | `PENDING` |

Metode (`service.id`): `QRIS` → `QRIS`, `VIRTUAL_ACCOUNT` → `VIRTUAL_ACCOUNT`, `EMONEY` → `E_WALLET`, `CREDIT_CARD` → `CREDIT_CARD`.

DOKU Checkout tidak memberi id transaksi, jadi `transactionId` selalu `null`.

### Kenapa `FAILED` dianggap masih `PENDING`?

Di DOKU Checkout, `FAILED` bukan status akhir: pelanggan bisa memilih metode lain di halaman yang sama. Checkout baru benar-benar ditutup oleh `EXPIRED` (saat `payment_due_date` habis).

Sebelum pelanggan memilih metode, API status menjawab **200 `PENDING`** (dengan `service.id` kosong), bukan 404.

### Webhook DOKU butuh body mentah

Signature webhook DOKU memuat `Digest` dari byte asli body. Karena itu `src/app.ts` menyimpan body mentah di `req.rawBody` lewat opsi `verify` milik `express.json`. Verifikasi webhook:

1. Header `Client-Id` harus sama dengan `DOKU_CLIENT_ID`, dan `Request-Id`, `Request-Timestamp`, `Signature`, serta `rawBody` harus ada. Kalau tidak → 401 `invalid_signature`.
2. Signature dihitung ulang dengan `Request-Target` = **path URL webhook kita** (mis. `/api/v1/webhooks/doku`, diambil dari `req.originalUrl` tanpa query).
3. Signature beda → 401 `invalid_signature`.
4. Body harus punya `order.invoice_number`. Kalau tidak → 400 `validation_failed`.
5. `invoice_number` dikembalikan ke bentuk reference (`PAY-<uuid>`). Invoice asing dikembalikan apa adanya, lalu diabaikan oleh webhook service.

## Piti

`src/lib/payment-gateway/piti.ts`. Piti by Layerbeat (https://docs.piti.id) lewat `fetch`, tanpa SDK. Transaksi diproses Manjo (PJP berizin BI); Piti sendiri tidak memegang izin PJP.

| Env | Fungsi |
|---|---|
| `PITI_SECRET_KEY` | Secret key dari dashboard Piti. `lbp_test_…` = mode test, `lbp_live_…` = live (base URL sama, `https://pay.piti.id`). Kosong = gateway tidak aktif |
| `PITI_WEBHOOK_SECRET` | Secret webhook (`whsec_…`). Kosong = webhook Piti dijawab 503 (status tetap tersinkron lewat polling) |
| `PITI_RETURN_URL` | Opsional. Halaman frontend tujuan pembeli setelah membayar. Kosong = URL bawaan aplikasi di dashboard Piti |

| Operasi | Request ke Piti |
|---|---|
| Checkout | `POST /v1/payments` `{ amount, reference, method: "any", expires_in: menit × 60, description, metadata }`, header `Idempotency-Key` = reference (kirim ulang tidak membuat payment kedua). Pembeli memilih QRIS / VA / kartu di halaman Piti. Hasil hanya URL (`checkout_url`), `token` = `null` |
| Status | `GET /v1/payments?reference=<reference>`. Kosong → `null`. Bila ada lebih dari satu (Piti tidak menjamin reference unik), yang paling maju dipakai (refunded > paid > pending > expired > failed) dan dicatat `logger.warn` |
| Cancel | Tidak ada API. `cancel()` tidak melakukan apa-apa; payment habis sendiri setelah `expires_in` |

### Pemetaan status & metode

| Piti | Qrave |
|---|---|
| `pending` | `PENDING` |
| `paid` | `PAID` (atau `REFUNDED` bila `refunded_amount` > 0, refund sebagian) |
| `refunded` | `REFUNDED` |
| `expired` | `EXPIRED` |
| `failed` | `FAILED` |

Metode: `qris` → `QRIS`, `va` → `VIRTUAL_ACCOUNT`, `card` → `CREDIT_CARD`, `any` (belum memilih) → `null`. Nominal yang dicocokkan adalah `amount` (yang diminta Qrave), bukan `total`, karena `total` bisa termasuk biaya VA bila biaya dibebankan ke pembeli.

### Webhook Piti

URL: `https://API_DOMAIN/api/v1/webhooks/piti`, didaftarkan di dashboard Piti (per aplikasi, per mode).

- Header `LayerbeatPay-Signature: t=<unix>,v1=<hex>`. `v1` = hex HMAC-SHA256 dengan `PITI_WEBHOOK_SECRET` atas `t + "." + body mentah`. Selisih `t` dengan jam server > 5 menit → 401. Dibandingkan dengan `timingSafeEqual`.
- `payment.*` → reference dari `data.reference`.
- `refund.*` hanya membawa `data.payment_id` → adapter mengambil payment-nya (`GET /v1/payments/<id>`) untuk mendapat reference. Karena itu `parseNotification` boleh async.
- `merchant.*` hanya menjadi pemicu: merchant dicari lewat `data.id`, lalu statusnya diambil ulang dari API Piti (event bisa datang tidak berurutan). Bila Piti gagal dihubungi, webhook dijawab error supaya dikirim ulang; event lain (`webhook.test`, `invoice.*`) dijawab 200 dan diabaikan.
- Piti mengirim ulang (at-least-once) sampai 9 kali; pemrosesan Qrave idempoten.

Postman: folder **30. Webhook Piti** (isi `pitiWebhookSecret` di Current value saja).

### Pendaftaran mitra sub-merchant dari Qrave

Pemilik business Qrave dapat membuka pendaftaran mandiri untuk mitra dari dashboard Qrave. Backend membuat merchant `mandiri` di Piti, meneruskan form verifikasi, rekening pencairan dan dokumen, lalu mengirim pengajuan. Data verifikasi dan rekening tidak disimpan di Qrave; database hanya menyimpan relasi business, ID merchant Piti, dan status pengajuan.

Endpoint berada di [referensi API](10-referensi-api.md#business--anggota). Hanya OWNER business yang dapat mengelola pengajuan. Pembuatan merchant memerlukan header `Idempotency-Key` dan `consent: true`; pengajuan ke Piti memerlukan `PITI_SECRET_KEY` live milik owner bisnis induk serta add-on Multi-Merchant yang aktif. Piti memproses verifikasi dan mengirim event `merchant.verification.approved`, `merchant.verification.rejected`, `merchant.agreement.signed`, dan `merchant.live` ke webhook yang sudah dikonfigurasi. Mitra perusahaan menandatangani perjanjiannya sendiri melalui tautan dari Piti.

Body pembuatan menerima `name`, `displayName`, `owner: { name, email }`, dan `consent: true`. Endpoint `PATCH verification` dan `PUT payout-account` meneruskan objek JSON ke Piti; frontend perlu mengirim field sesuai form verifikasi Piti. `GET verification` mengembalikan ringkasan kelengkapan dari Piti tanpa data pribadi: `status`, `businessType`, `missing`, `steps[]` (`key`, `title`, `complete`, `missing`, `fixNote`), `documents[]` (`id`, `kind`, `filename`, `contentType`, `size`, `source`, `createdAt`), `payoutAccount` (nomor rekening tersamar), `submittedAt`, `reviewedAt`, `reviewNote`, dan `reviewItems[]`. Semua respons tulis (`PATCH verification`, `PUT payout-account`, upload dokumen, `submit`) juga menyertakan objek `verification` yang sama. Status Qrave (`status`) diturunkan dari `Merchant.status` dan `verification_status` Piti: `draft`, `submitted` (termasuk yang verifikasinya sudah `approved` tapi belum `live`), `rejected`, `live`, atau `suspended`. `review_note` diambil dari `GET /verification`, bukan dari `GET /merchants/{id}`. Upload ke Qrave memakai multipart dengan file `file` dan field teks `kind`. Backend meneruskan bytes mentah ke Piti, `kind` sebagai query parameter, MIME di `Content-Type`, dan nama file URL-encoded di `X-Filename`. Batasnya 5 MB, kecuali dokumen `akta` sampai 15 MB. Tetapkan `business_type` di verifikasi sebelum mengunggah dokumen. `POST submit` memerlukan `{ "consent": true }` untuk konfirmasi Qrave; bila respons Piti menyatakan `terms_required`, kirim juga `acceptTerms` sesuai versi terms Piti dan `ownerEmail` bila diminta untuk pemilik merchant. `POST agreement/sign-link` mengirim ulang tautan tanda tangan PKS (berlaku 30 hari; tautan lama tidak berlaku lagi) dan opsional mengoreksi `name`/`email` penanda tangan. Qrave menyimpan waktu persetujuan, tetapi tidak menyimpan nilai form, rekening, atau dokumen.

Kesalahan dari Piti diteruskan dengan kode `piti_request_rejected` dan `fields.piti` berisi kode error Piti (mis. `terms_required`, `kyc_locked`, `agreement_not_open`). Status HTTP Piti 400/409/413/422 diteruskan apa adanya, 429 → 429, sedangkan 401/403/5xx → 502 karena menyangkut kunci atau layanan server; bila Piti tidak terjangkau → 502 `piti_unavailable`. `submit` yang ditolak Piti dengan `kyc_incomplete` → 422 `piti_verification_incomplete` dengan `fields.missing`.

Swafoto mitra perorangan (`business_type: individual`) tidak bisa di-upload sebagai file. `POST verification/selfie-link` dengan `{ email }` meminta Piti mengirim tautan kamera ke pemilik mitra (berlaku 7 hari, maksimal 5 kali sehari); hasilnya `{ email, expiresAt }`. Pantau `documents` dan `missing` di `GET verification` sampai kedua foto masuk, baru `submit`. Jenis dokumen yang bisa di-upload: perorangan `ktp`, `bank_book`, `other`; perusahaan juga `npwp`, `nib`, `akta`, `akta_perubahan`, `sk_kemenkumham`. Isi `business_type` sebelum upload.

`GET` detail juga mengembalikan `nmid` dan `agreement` (`status`, `signerEmail`, `signedAt`, `linkSentAt`, `linkExpiresAt`; `null` bila tidak ada PKS).

**Satu mitra per business**, dipakai semua outlet-nya. Pembuatan kedua → 409 `sub_merchant_already_exists`. Mitra yang ditolak diperbaiki lalu di-`submit` lagi, bukan dibuat ulang.

### Pembayaran order atas nama mitra

Dengan `PAYMENT_GATEWAY_ORDER=piti`, checkout order dibuat atas nama mitra milik business (header `Piti-Merchant`). Piti mencairkan dananya langsung ke rekening mitra.

- Business tanpa mitra berstatus `live` → 503 `payment_gateway_unavailable` dan `onlinePayment: false` di menu publik. Order tidak pernah jatuh ke akun Qrave.
- ID mitra disimpan di `Payment.gatewayMerchantId` dan dipakai lagi saat cek status. `null` = dana masuk ke akun Qrave.
- Payment dengan `gatewayMerchantId` **tidak** menambah saldo outlet dan refund-nya tidak mendebit saldo. Tidak ada penarikan lewat Qrave untuk uang ini.
- Refund dilakukan di dashboard Piti pada mitra tersebut. Antrean NEEDS_REFUND menampilkan `gatewayMerchantId`.
- Event refund milik mitra membawa `business_id`; adapter memakainya untuk mencari payment. Tanpa header, Piti menjawab 404.
- Langganan tidak berubah: tetap ke akun Qrave, tanpa `Piti-Merchant`.
- Piti tidak mengirim event saat mitra di-`suspended`. Status lokal baru berubah saat owner membuka detail; sampai saat itu checkout gagal dengan 502.

Catatan: Piti mensyaratkan kunci induk live untuk satu bisnis induk. Integrasi saat ini memakai satu `PITI_SECRET_KEY` server, jadi seluruh sub-merchant yang dibuat melalui API ini berada di bawah akun induk Piti yang terkait dengan kunci tersebut.

## Webhook

`src/modules/webhook/`. Route publik, tanpa login dan **tanpa** header CSRF (dipasang sebelum `requireCsrfHeader`). Keamanannya dari signature dan pengecekan ulang status ke API gateway.

| Method | Path | Akses | Catatan |
|---|---|---|---|
| POST | `/webhooks/midtrans` | Publik (server Midtrans) | Daftarkan di Dashboard Midtrans → Settings → Payment → Notification URL |
| POST | `/webhooks/doku` | Publik (server DOKU) | |

Respons sukses selalu `200 { "success": true }`.

### Alur

```
1. getGateway(nama dari URL)                         gateway belum dikonfigurasi → 503
2. gateway.parseNotification(req) → reference        body salah → 400, signature salah → 401
3. Reference tanpa prefix SUB-/PAY-, atau id bukan UUID
     → dicatat di log, 200 (mis. tombol "test notification" di dashboard)
4. gateway.getStatus(reference)                      status asli dari gateway
     null → dicatat di log, 200
5. Prefix SUB- → applyGatewayResult (billing)
   Prefix PAY- → applyOrderGatewayResult (payment)
6. 200
```

Return tanpa error = 200, gateway berhenti mengirim ulang. Error 5xx = gateway mengirim ulang nanti.

### Idempotensi

Notifikasi yang sama boleh datang berkali-kali. `applyOrderGatewayResult` mengunci order, membaca ulang status Payment, dan hanya bertindak bila statusnya memang berubah (mis. `PAID` yang sudah `PAID` diabaikan). Penjaga di database:

- Unique index parsial: satu order hanya boleh punya **satu** Payment `PAID`.
- Unique `[provider, providerReference]` di `Payment`.
- Unique parsial `[paymentId, type]` di ledger saldo, jadi kredit tidak bisa tercatat dua kali.

Postman: folder **18. Webhook Midtrans**.

## Pembayaran online order QR

`src/modules/payment/`. Pelanggan membayar order QR sendiri dari halaman meja. Butuh fitur paket `onlinePayment` (lihat [22 · Paket & Langganan](22-paket-langganan.md)). Alur order dan dapur ada di [24 · Order, Kasir & Dapur](24-order-kasir-dapur.md).

| Method | Path | Akses | Catatan |
|---|---|---|---|
| POST | `/public/tables/:qrToken/orders/:orderId/pay` | Publik | Mulai atau lanjutkan checkout. 201 = checkout baru, 200 = checkout lama dipakai ulang |
| GET | `/public/tables/:qrToken/orders/:orderId/payment` | Publik | Status pembayaran, dipoll setelah popup/halaman bayar ditutup |

Keduanya memakai rate limit `publicLimiter` (120 request per menit per IP). Order harus milik meja dari token QR. Kalau tidak → 404. Seperti semua request non-GET, `POST` tetap wajib header `X-Requested-With`.

### Mulai checkout

Respons:

```json
{
  "success": true,
  "data": {
    "paymentId": "8c1f...",
    "amount": "23100",
    "expiresAt": "2026-12-04T03:15:00.000Z",
    "snapToken": "66e4fa55-...",
    "redirectUrl": "https://app.sandbox.midtrans.com/snap/v4/redirection/...",
    "reused": false
  }
}
```

```
1. Paket tanpa fitur onlinePayment                    → 403 plan_feature_unavailable
2. resolveOrderCheckout()                             → 503 bila belum dikonfigurasi, atau (Piti) mitra belum live
3. Lock order. Status bukan PENDING_PAYMENT           → 409 order_not_payable
   Sudah ada Payment PAID                             → 409 order_already_paid
4. Ada checkout PENDING yang sisa waktunya ≥ 1 menit  → kembalikan checkout itu (200, reused: true)
5. Buat Payment { status: PENDING, method: OTHER, provider: <gateway>,
                  expiresAt: sekarang + 15 menit } + audit payment.online-start
6. Commit, lalu panggil gateway.createCheckout() DI LUAR transaction
   reference = PAY-<paymentId>, itemName = "<nama outlet> - <nomor order>"
7. Simpan checkoutToken & checkoutUrl → 201
   Gateway gagal → Payment jadi FAILED, error 502 diteruskan.
   Percobaan berikutnya membuat checkout baru.
```

| Konstanta | Nilai | Lokasi |
|---|---|---|
| `ONLINE_CHECKOUT_MINUTES` | 15 menit | `payment.service.ts` |
| `REUSE_MARGIN_MS` | 1 menit (sisa minimal agar checkout dipakai ulang) | `payment.service.ts` |
| `EXPIRY_GRACE_MS` | 2 menit (toleransi jam server vs gateway) | `payment.service.ts` |

### Catatan frontend

- `snapToken` bisa `null` (DOKU). Kalau `null`, **redirect** ke `redirectUrl`. Kalau ada, boleh membuka popup Snap dengan token itu.
- Setelah popup/halaman bayar ditutup, poll `GET .../payment`.
- `method` di Payment baru terisi metode asli saat lunas (sebelum itu `OTHER`).

### Status & sinkron

`GET .../payment` mengembalikan order dan Payment online terbaru:

```json
{
  "success": true,
  "data": {
    "order": { "id": "...", "orderNumber": "...", "status": "PLACED", "total": "23100" },
    "payment": {
      "id": "...", "status": "PAID", "method": "QRIS", "amount": "23100",
      "provider": "midtrans", "expiresAt": "...", "paidAt": "..."
    }
  }
}
```

`payment` bernilai `null` bila belum pernah checkout online. Kalau Payment masih `PENDING`, endpoint ini lebih dulu **sinkron ke gateway** (cadangan bila webhook belum sampai):

1. `getGateway(payment.provider).getStatus(PAY-<id>)`. Ada hasil → `applyOrderGatewayResult`.
2. Belum ada transaksi di gateway dan `expiresAt` + 2 menit sudah lewat → diperlakukan `EXPIRED`.
3. Gagal menghubungi gateway → hanya dicatat di log, respons tetap 200 dengan status terakhir.

### Hasil dari gateway (`applyOrderGatewayResult`)

Dipanggil oleh webhook dan sinkron. Semua di dalam satu transaction dengan order dikunci, jadi webhook dan kasir untuk order yang sama antre.

| Status gateway | Kondisi Payment | Efek |
|---|---|---|
| `PAID` | Sudah `PAID` | Diabaikan (duplikat) |
| `PAID` | Nominal gateway ≠ `amount` | Dicatat di log sebagai error, tidak diubah |
| `PAID` | Order sudah dibayar di tempat lain / bukan `PENDING_PAYMENT` | Payment `CANCELLED` + `refundRequiredAt` (antrean NEEDS_REFUND, lihat bawah) |
| `PAID` | Normal | Payment `PAID` (+ `paidAt`, `providerReference`, `method`), kredit saldo pending outlet (kecuali dana mitra Piti), order `PLACED`, tiket dapur dibuat, audit `payment.online-paid` |
| `FAILED` / `EXPIRED` | `PENDING` | Payment ikut `FAILED` / `EXPIRED`. Order tetap `PENDING_PAYMENT` (bisa coba lagi atau bayar di kasir). Audit `payment.online-closed` |
| `REFUNDED` | `PAID` | Payment `REFUNDED`, saldo outlet didebit, order `CANCELLED`, tiket dapur dibatalkan, audit `payment.online-refunded` |
| `REFUNDED` | `CANCELLED` + `refundRequiredAt` + belum `refundedAt` | Antrean NEEDS_REFUND selesai otomatis: `refundedAt` diisi, audit `payment.needs-refund-resolved` |
| lainnya | | Diabaikan |

Setelah commit, perubahan tiket dikirim ke layar dapur lewat realtime (lihat [29 · Realtime](29-realtime.md)). Kredit dan debit saldo dijelaskan di [26 · Saldo & Penarikan](26-saldo-penarikan.md).

Refund pembayaran online **hanya** lewat dashboard gateway. `POST /outlets/:outletId/payments/:paymentId/refund` menolak Payment gateway dengan 409 `payment_not_refundable`.

### Pelanggan akhirnya bayar di kasir

Saat kasir mencatat pembayaran (`POST /outlets/:outletId/orders/:orderId/payments`) atau staf membatalkan order:

1. Di dalam transaction: semua Payment online `PENDING` milik order itu → `CANCELLED`.
2. Setelah commit: `cancelAtGateway()` memanggil `cancel()` di gateway masing-masing. Best effort: gagal hanya dicatat di log. DOKU tidak punya API cancel, jadi tidak ada request ke DOKU. Link bayarnya habis sendiri saat `payment_due_date` lewat.

### Uang online masuk terlambat (NEEDS_REFUND)

Kalau pelanggan tetap membayar online setelah order dibayar di kasir atau dibatalkan, uangnya sudah masuk ke gateway, tapi tidak boleh ada dua Payment `PAID`. Payment online itu:

- status `CANCELLED`,
- `notes` = `"NEEDS_REFUND: dibayar online setelah order dibayar/dibatalkan"`,
- `refundRequiredAt` diisi,
- audit `payment.needs-refund`.

Uang dikembalikan manual oleh super admin lewat dashboard gateway. Antrean ini selesai dengan salah satu cara:

| Cara | Efek |
|---|---|
| Gateway mengirim notifikasi refund untuk Payment itu | `refundedAt` diisi otomatis, `refundReference` = `"Notifikasi refund dari gateway"` |
| Super admin menandai manual: `POST /admin/payments/:id/mark-refunded`, body `{ "reference": "..." }` | `refundedAt` + `refundReference` diisi |

Daftar antrean: `GET /admin/payments/needs-refund`. Lihat [28 · Panel Super Admin](28-panel-super-admin.md).

## Postman

| Folder | Isi |
|---|---|
| 17. Langganan via Midtrans (Sandbox) | Checkout `SUB-` |
| 18. Webhook Midtrans | Signature salah (401) dan simulasi notifikasi. Butuh variable `midtransServerKey` (isi di Current value, jangan di-share) |
| 21. Bayar Online Order QR (Sandbox) | Bayar online sampai `PAID`, bayar di kasir saat checkout online terbuka, ditolak 403 di paket FREE |
| 30. Webhook Piti | Tanpa signature (401), `webhook.test` dengan signature benar (200), signature kedaluwarsa (401). Butuh variable `pitiWebhookSecret` = `PITI_WEBHOOK_SECRET` server (Current value saja) |

## Test otomatis

| File | Isi |
|---|---|
| `tests/online-payment.test.ts` | Checkout, pakai ulang, 502, webhook, sinkron status, expire, bayar di kasir, NEEDS_REFUND, refund dari dashboard |
| `tests/doku.test.ts` | `invoice_number`, signature request & webhook, `FAILED` vs `EXPIRED`, invoice asing, pindah gateway, tanpa cancel |
| `tests/billing.test.ts` | Pembayaran langganan `SUB-` |

Semua request ke gateway di-mock, tidak ada request sungguhan. Lihat [15 · Testing](15-testing.md).
