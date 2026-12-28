# 29 · Realtime

## Gambaran besar

Layar dapur (KDS) dan layar kasir menerima perubahan secara langsung lewat **Socket.IO**. Socket.IO di sini **satu arah**: server hanya mengirim event. Semua perubahan data (ubah status tiket, bayar, refund, tandai habis) tetap lewat REST API.

| | Room dapur | Room kasir |
|---|---|---|
| Nama room | `kitchen:<outletId>` | `cashier:<outletId>` |
| Masuk / keluar | `kitchen:join` / `kitchen:leave` | `cashier:join` / `cashier:leave` |
| Siapa | Owner/admin business, semua anggota outlet | Owner/admin business, `MANAGER`/`CASHIER` outlet. `KITCHEN_STAFF` ditolak |
| Paket | Hanya paket dengan fitur `kds` | Semua paket |
| Event | `kitchen:ticket`, `business:suspended`, `business:closed` | `cashier:attention`, `cashier:order-refunded`, `cashier:order-updated`, `menu:sold-out`, `stock:low`, `business:suspended`, `business:closed` |

Kode ada di `src/realtime/socket.ts`. Socket.IO memakai **HTTP server yang sama** dengan Express (satu port). `src/server.ts` memanggil `initRealtime(server)` sebelum `server.listen`.

### Butuh server yang berjalan terus

Realtime hanya aktif kalau aplikasi dijalankan lewat `src/server.ts` (mis. `npm start`, Docker, VPS). Di Vercel, `src/server.ts` tidak dipakai (lihat [16 · Deployment](16-deployment.md#vercel)), jadi `initRealtime` tidak pernah dipanggil. Akibatnya:

- `emitToKitchen` / `emitToCashier` tidak melakukan apa-apa (`io` masih `null`). REST API tetap berjalan normal.
- Client tidak bisa connect. Layar dapur/kasir harus memakai polling REST (lihat [Setelah reconnect](#setelah-reconnect-ambil-ulang-lewat-rest)).

### Lebih dari satu instance

Tanpa `REDIS_URL`, event hanya sampai ke klien yang tersambung ke **proses yang sama** dengan yang mengirim event. Dengan `REDIS_URL`, server memasang `@socket.io/redis-adapter`, jadi `emitToKitchen`/`emitToCashier` dari instance mana pun sampai ke semua klien di room tersebut. Load balancer wajib memakai sticky session. Lihat [16 · Banyak instance](16-deployment.md#banyak-instance-load-balancer).

## Koneksi & autentikasi

Autentikasi dilakukan **sekali saat handshake** (`io.use`):

1. Token diambil dari `auth.token` (client non-browser), atau dari cookie `access_token` (browser mengirimnya otomatis).
2. Token diverifikasi seperti access token biasa (lihat [04 · Autentikasi & Sesi](04-autentikasi-sesi.md#memakai-access-token)).
3. User harus ada dan `active = true`.
4. Gagal → client menerima `connect_error` dengan `message: "unauthenticated"`.
5. Error tak terduga saat handshake → `connect_error` dengan `message: "internal_error"`.

CORS Socket.IO sama dengan Express: hanya `WEB_ORIGIN`, `credentials: true`. Lihat [02 · Konfigurasi](02-konfigurasi.md).

Access token berumur 15 menit, tapi koneksi yang sudah terbentuk **tidak** diputus saat token kedaluwarsa, karena token hanya dicek saat handshake. Kalau koneksi putus lalu client reconnect dengan token yang sudah kedaluwarsa, handshake gagal dengan `unauthenticated`. Panggil `POST /auth/refresh` dulu, lalu connect lagi.

## Masuk & keluar room

Semua event join/leave menerima payload `{ outletId }` (UUID) dan membalas lewat **ack**:

```ts
{ ok: true } | { ok: false, error: string }
```

### `kitchen:join`

| Kondisi | Ack |
|---|---|
| Berhasil | `{ ok: true }` |
| `outletId` bukan UUID | `{ ok: false, error: "not_found" }` |
| Tidak punya akses ke outlet, atau outlet nonaktif | `{ ok: false, error: "not_found" }` |
| Anggota outlet/business yang disuspend super admin | `{ ok: false, error: "business_suspended" }` |
| Paket business tidak punya fitur `kds` | `{ ok: false, error: "plan_feature_unavailable" }` |
| Error server | `{ ok: false, error: "internal_error" }` |

Aturan akses sama dengan REST (`resolveOutletAccess`): owner/admin business pemilik outlet, atau anggota outlet dengan role apa pun.

### `cashier:join`

| Kondisi | Ack |
|---|---|
| Berhasil | `{ ok: true }` |
| `outletId` bukan UUID, atau tidak punya akses | `{ ok: false, error: "not_found" }` |
| Anggota outlet/business yang disuspend super admin | `{ ok: false, error: "business_suspended" }` |
| Anggota outlet dengan role `KITCHEN_STAFF` | `{ ok: false, error: "forbidden" }` |
| Error server | `{ ok: false, error: "internal_error" }` |

Diizinkan: anggota business (owner/admin), `MANAGER`, dan `CASHIER` outlet. Tidak ada cek paket, karena kasir ada di semua paket.

### `kitchen:leave` / `cashier:leave`

Keluar dari room. Selalu dibalas `{ ok: true }`, termasuk kalau payload tidak valid.

Client boleh tidak mengirim callback ack; server tetap memproses tanpa error.

## Event

Semua event dikirim **setelah transaction commit**, supaya client tidak menerima data yang ternyata di-rollback. Gagal mengirim event tidak menggagalkan request REST-nya.

### `kitchen:ticket` (room dapur)

Payload = **satu tiket lengkap**, bentuknya sama dengan satu elemen `GET /outlets/:outletId/kitchen/tickets`:

```json
{
  "id": "…",
  "outletId": "…",
  "orderId": "…",
  "ticketNumber": "…",
  "status": "IN_PROGRESS",
  "sentAt": "…",
  "completedAt": null,
  "createdAt": "…",
  "updatedAt": "…",
  "order": {
    "id": "…",
    "orderNumber": "…",
    "orderType": "DINE_IN",
    "source": "QR",
    "status": "IN_PREPARATION",
    "customerName": null,
    "notes": null,
    "table": { "id": "…", "name": "Meja 3" }
  },
  "items": [
    {
      "id": "…",
      "kitchenTicketId": "…",
      "orderItemId": "…",
      "quantity": 1,
      "status": "IN_PROGRESS",
      "createdAt": "…",
      "updatedAt": "…",
      "orderItem": {
        "productName": "Kopi Susu",
        "variantName": "L",
        "notes": "less sugar",
        "unavailableAt": null,
        "voidedAt": null,
        "modifiers": [{ "name": "Extra shot" }]
      }
    }
  ]
}
```

Dikirim saat:

| Kejadian | Asal |
|---|---|
| Order POS dibuat dan langsung `PLACED` | `order.service` (buat order) |
| Order QR dibayar di kasir lalu masuk dapur | `payment.service` (catat pembayaran) |
| Order QR lunas lewat gateway | `payment.service` (notifikasi gateway) |
| Status tiket / item diubah dapur | `kitchen.service` (`PATCH .../kitchen/tickets/...`) |
| Item ditandai tidak tersedia | `kitchen.service` (`POST .../items/:itemId/unavailable`) |
| Order diubah ke `SERVED` / `COMPLETED` (tiket `READY`-nya dikirim ulang dengan `order.status` baru) | `order.service` (`PATCH .../orders/:orderId/status`) |
| Order dibatalkan | `order.service` (cancel) → tiket `CANCELLED` |
| Pembayaran di-refund (kasir atau dashboard gateway) | `payment.service` → tiket `CANCELLED` |
| Refund tunai sebagian/seluruh item | `payment.service` → item/tiket `CANCELLED` |

Untuk kejadian tingkat order, server mengirim **semua tiket** order itu, satu event per tiket. Client cukup mengganti tiket dengan `id` yang sama; tiket `CANCELLED`, dan tiket `READY` yang `order.status`-nya `SERVED`/`COMPLETED`/`CANCELLED`, dihapus dari tampilan.

### `cashier:attention` (room kasir)

Dapur menandai item tidak bisa dibuat. Kasir perlu menindaklanjuti (ganti menu atau refund tunai).

```json
{
  "orderId": "…",
  "orderNumber": "…",
  "table": { "id": "…", "name": "Meja 3" },
  "item": {
    "orderItemId": "…",
    "productName": "Kopi",
    "variantName": null,
    "quantity": 1
  },
  "productSoldOut": true,
  "at": "2026-12-04T03:15:00.000Z"
}
```

| Field | Arti |
|---|---|
| `table` | Meja order, atau `null` (mis. takeaway) |
| `productSoldOut` | `true` kalau produk (atau variannya) sekaligus ditandai habis hari ini. Saat itu `menu:sold-out` juga dikirim |
| `at` | `OrderItem.unavailableAt` |

### `cashier:order-refunded` (room kasir)

Refund tunai tercatat (`POST /outlets/:outletId/orders/:orderId/cash-refunds`). Layar kasir lain bisa memperbarui tanda "perlu ditindaklanjuti".

```json
{
  "orderId": "…",
  "refundId": "…",
  "amount": "20000",
  "orderStatus": "CANCELLED",
  "needsAttention": false
}
```

`needsAttention` = `true` kalau order masih punya item yang ditandai tidak tersedia tapi belum di-void (`unavailableAt` terisi, `voidedAt` kosong).

### `cashier:order-updated` (room kasir)

Total order yang belum dibayar berubah: item dihapus (`void-items`), item ditambah (`items`), atau diskon diubah (`discount`). Layar kasir lain memperbarui total dan tanda "perlu ditindaklanjuti".

```json
{
  "orderId": "…",
  "total": "11000",
  "needsAttention": false
}
```

### `menu:sold-out` (room kasir)

Tanda habis produk atau varian berubah.

```json
{
  "productId": "…",
  "variantId": null,
  "soldOut": false,
  "soldOutDate": null
}
```

| Field | Arti |
|---|---|
| `variantId` | `null` = seluruh produk, terisi = satu varian saja |
| `soldOut` | Status habis sekarang |
| `soldOutDate` | Tanggal habis (berlaku sampai akhir hari bisnis outlet), atau `null` |

Dikirim saat:

- `PUT /outlets/:outletId/products/:productId/sold-out`
- `PUT /outlets/:outletId/variants/:variantId/sold-out`
- Dapur menandai item tidak tersedia dan produk/variannya ikut ditandai habis
- Stok yang dilacak menjadi 0, atau terisi lagi ([37](37-stok.md)). `soldOutDate` bisa `null` walau `soldOut: true`

Lihat [23 · Katalog & Menu](23-katalog-menu.md) untuk aturan tanda habis dan [24 · Order, Kasir & Dapur](24-order-kasir-dapur.md) untuk alur dapur.

### `stock:low` (room kasir, Pro)

Sisa stok baru saja turun ke batas menipis atau di bawahnya. Dikirim sekali per penurunan, tidak diulang di order berikutnya. Kalau langsung 0, yang dikirim hanya `menu:sold-out`.

```json
{ "productId": "...", "variantId": null, "productName": "Teh Botol", "variantName": null, "stockQty": 5, "lowStockThreshold": 5 }
```

Lihat [37 · Stok Barang Jadi](37-stok.md).

### `business:suspended` (room dapur & kasir)

Super admin men-suspend business. Dikirim ke semua room dapur dan kasir outlet business itu, lalu socket **dikeluarkan dari room** tersebut (koneksi tetap hidup, karena user bisa anggota business lain). Join ulang → `business_suspended`.

```json
{ "businessId": "…" }
```

Tampilkan halaman "usaha dinonaktifkan". Lihat [28 · Panel Super Admin](28-panel-super-admin.md#suspend-business).

### `business:closed` (room dapur & kasir)

Sama dengan `business:suspended`, tapi business ditutup permanen oleh owner. Join ulang → `not_found`. Lihat [33](33-hapus-akun-data-pribadi.md#tutup-usaha).

### User dinonaktifkan / menghapus akun

Saat super admin menonaktifkan user, atau user meminta hapus akun, semua socket user itu **diputus** (`disconnect` dengan alasan `"io server disconnect"`). Socket.IO tidak menyambung ulang otomatis untuk alasan ini, dan handshake berikutnya gagal dengan `unauthenticated`.

## Setelah reconnect: ambil ulang lewat REST

Event yang terjadi saat koneksi putus **tidak dikirim ulang**. Setelah reconnect (dan join ulang room), ambil ulang datanya lewat REST:

| Layar | Endpoint | Catatan |
|---|---|---|
| Dapur | `GET /outlets/:outletId/kitchen/tickets?updatedSince=<ISO>` | Hanya tiket yang berubah setelah waktu itu, **semua status** (termasuk `CANCELLED`), supaya layar tahu tiket mana yang harus dihapus. Maks 200 tiket |
| Dapur (awal) | `GET /outlets/:outletId/kitchen/tickets` | Tanpa filter = tiket aktif (`PENDING`, `IN_PROGRESS`, `READY`). Bisa juga `?status=...` |
| Kasir | `GET /outlets/:outletId/orders?needsAttention=true` | Order yang punya item tidak tersedia dan belum ditindaklanjuti |

`updatedSince` harus berupa datetime ISO 8601 dengan offset, mis. `2026-12-04T03:00:00Z`. Simpan `updatedAt` terbesar dari tiket yang sudah diterima, lalu kirim nilai itu saat reconnect.

Endpoint yang sama bisa dipakai sebagai polling kalau realtime tidak tersedia.

## Contoh client (socket.io-client)

```js
import { io } from "socket.io-client";

// Browser: cookie access_token ikut otomatis (withCredentials).
// Non-browser: kirim token lewat auth: { token }.
const socket = io("https://api.example.com", { withCredentials: true });

let lastUpdatedAt = null;

socket.on("connect", async () => {
  const res = await socket.emitWithAck("kitchen:join", { outletId });
  if (!res.ok) {
    console.error("join gagal:", res.error); // not_found / plan_feature_unavailable
    return;
  }
  // Pertama kali: semua tiket aktif. Setelah reconnect: yang berubah saja.
  const qs = lastUpdatedAt ? `?updatedSince=${encodeURIComponent(lastUpdatedAt)}` : "";
  const r = await fetch(`/api/v1/outlets/${outletId}/kitchen/tickets${qs}`, { credentials: "include" });
  (await r.json()).data.forEach(upsertTicket);
});

socket.on("connect_error", async (err) => {
  if (err.message === "unauthenticated") {
    // Access token kedaluwarsa: refresh, lalu coba lagi.
    await fetch("/api/v1/auth/refresh", {
      method: "POST",
      credentials: "include",
      headers: { "X-Requested-With": "XMLHttpRequest" },
    });
    socket.connect();
  }
});

socket.on("kitchen:ticket", upsertTicket);

function upsertTicket(ticket) {
  if (!lastUpdatedAt || ticket.updatedAt > lastUpdatedAt) lastUpdatedAt = ticket.updatedAt;
  // ganti tiket dengan id yang sama; hapus dari layar kalau status CANCELLED,
  // atau READY dengan order.status SERVED / COMPLETED / CANCELLED
}
```

Layar kasir sama, dengan `cashier:join` dan mendengarkan `cashier:attention`, `cashier:order-refunded`, `cashier:order-updated`, `menu:sold-out`.

Setelah `connect_error`, Socket.IO tidak otomatis mencoba lagi untuk error dari middleware server, jadi `socket.connect()` dipanggil manual. Lihat [17 · Integrasi Frontend](17-integrasi-frontend.md) untuk alur refresh token.

## Testing

`tests/realtime.test.ts` menjalankan HTTP server + Socket.IO sungguhan di port acak dan connect dengan `socket.io-client` (`auth: { token }`). Lihat [15 · Testing](15-testing.md).
