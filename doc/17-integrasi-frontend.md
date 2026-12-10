# 17 · Integrasi Frontend

Panduan untuk developer frontend (React, Vue, Next.js, Svelte, dan sebagainya) yang memakai API ini. Urutan pengerjaan seluruh aplikasi dari awal sampai rilis ada di [36 · Panduan Frontend](36-panduan-frontend.md).

## Aturan dasar

1. **Selalu kirim cookie:** `credentials: "include"` (fetch) atau `withCredentials: true` (axios).
2. **Setiap request non-GET wajib membawa header `X-Requested-With`**, misalnya `XMLHttpRequest`.
3. **Token tidak perlu disimpan di frontend.** Token ada di cookie `httpOnly` dan dikelola browser. Jangan memakai `localStorage` untuk token.
4. **Gunakan `code`**, bukan `message`, untuk menentukan tampilan dan teks ke user.
5. Frontend harus berjalan di origin yang sama dengan `WEB_ORIGIN` (CORS hanya mengizinkan origin itu).

## Klien API dengan refresh otomatis

Access token berumur 15 menit. Kalau sebuah request mendapat `401`, panggil `/auth/refresh` **sekali**, lalu ulangi request aslinya.

Prinsip pentingnya:

- **Hanya satu refresh berjalan pada satu waktu.** Kalau 5 request gagal bersamaan, kelimanya menunggu promise refresh yang sama, bukan memicu 5 refresh paralel. Refresh paralel justru bisa dianggap pencurian token oleh backend.
- **Kalau `/auth/refresh` gagal, ulangi request asli sekali.** Bisa jadi tab lain sudah refresh duluan dan cookie baru sudah tersimpan (lihat [masa toleransi](04-autentikasi-sesi.md#masa-toleransi-10-detik-reuse_grace_ms)). Kalau tetap 401, arahkan ke halaman login.
- **Jangan me-refresh untuk endpoint auth itu sendiri** (`/auth/login`, `/auth/refresh`, dan seterusnya).

```ts
const API = "http://localhost:4000/api/v1";

export class ApiError extends Error {
  constructor(public status: number, public code: string, public fields?: Record<string, string[]>) {
    super(code);
  }
}

let refreshing: Promise<boolean> | null = null;

const refreshSession = () => {
  refreshing ??= fetch(`${API}/auth/refresh`, {
    method: "POST",
    credentials: "include",
    headers: { "X-Requested-With": "XMLHttpRequest" },
  })
    .then((r) => r.ok)
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
};

const rawRequest = (path: string, init: RequestInit = {}) =>
  fetch(`${API}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      "X-Requested-With": "XMLHttpRequest",
      ...init.headers,
    },
  });

export async function api<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  let res = await rawRequest(path, init);

  if (res.status === 401 && !path.startsWith("/auth/")) {
    await refreshSession();
    res = await rawRequest(path, init);
    if (res.status === 401) {
      window.location.href = "/login";
      throw new ApiError(401, "unauthenticated");
    }
  }

  if (res.status === 204) return undefined as T;
  const body = await res.json();
  if (!res.ok) throw new ApiError(res.status, body.error?.code, body.error?.fields);
  return body as T;
}
```

Contoh pemakaian:

```ts
const { data: me } = await api<{ data: Profile }>("/auth/me");

await api("/auth/me", { method: "PATCH", body: JSON.stringify({ name: "Nama Baru" }) });
```

### Dengan axios

```ts
const http = axios.create({
  baseURL: "http://localhost:4000/api/v1",
  withCredentials: true,
  headers: { "X-Requested-With": "XMLHttpRequest" },
});

let refreshing: Promise<unknown> | null = null;

http.interceptors.response.use(undefined, async (error) => {
  const original = error.config;
  if (error.response?.status !== 401 || original._retried || original.url.startsWith("/auth/")) {
    throw error;
  }
  original._retried = true;
  refreshing ??= http.post("/auth/refresh").catch(() => null).finally(() => (refreshing = null));
  await refreshing;
  return http(original);
});
```

## Status login saat aplikasi dibuka

Panggil `GET /auth/me` saat aplikasi dimuat:

- `200` → user sudah login, dan simpan profilnya di state.
- `401` → klien di atas mencoba refresh dulu. Kalau tetap gagal, user belum login.

Cookie `httpOnly` tidak bisa dibaca JavaScript, jadi **satu-satunya cara** mengetahui status login adalah bertanya ke server.

## Login

```ts
try {
  const { data: user } = await api<{ data: User }>("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
} catch (e) {
  if (e instanceof ApiError) {
    switch (e.code) {
      case "invalid_credentials": tampilkan("Email atau password salah"); break;
      case "email_not_verified":  tampilkanTombolKirimUlangVerifikasi(email); break;
      case "too_many_attempts":   tampilkan("Terlalu banyak percobaan, coba lagi nanti"); break;
    }
  }
}
```

## Login Google

Pakai Google Identity Services. `client_id` = `GOOGLE_CLIENT_ID` yang sama dengan backend.

```html
<script src="https://accounts.google.com/gsi/client" async></script>
<div id="google-button"></div>
```

```ts
window.google.accounts.id.initialize({
  client_id: "xxxx.apps.googleusercontent.com",
  callback: async ({ credential }) => {
    const { data: user } = await api<{ data: User }>("/auth/google", {
      method: "POST",
      body: JSON.stringify({ credential }),
    });
  },
});
window.google.accounts.id.renderButton(document.getElementById("google-button")!, {
  theme: "outline",
  size: "large",
});
```

Yang dikirim adalah `credential` (ID token), **bukan** access token Google. Origin frontend wajib terdaftar di **Authorized JavaScript origins**. Lihat [07-login-google.md](07-login-google.md).

| `code` error | Tampilan |
|---|---|
| `google_account_conflict` | "Email ini sudah terhubung dengan akun Google lain" |
| `account_disabled` | "Akun dinonaktifkan" |
| `invalid_google_token` | "Login Google gagal, coba lagi" |

## Register

```ts
await api("/auth/register", {
  method: "POST",
  body: JSON.stringify({ name, email, password }),
});
tampilkan("Cek email kamu untuk link verifikasi");
```

Respons register **selalu** sukses (202). Jangan menampilkan "email sudah terdaftar", karena memang tidak ada informasi itu. Tampilkan error hanya untuk `validation_failed` (lihat `fields`).

Validasi di frontend (sesuaikan dengan backend): nama 1–100 karakter, password minimal 12 karakter dan maksimal 72 byte (untuk huruf biasa, 72 karakter).

## Halaman `/verify-email`

Link di email: `WEB_ORIGIN/verify-email?token=xxx`.

```ts
const token = new URLSearchParams(location.search).get("token");
history.replaceState(null, "", "/verify-email");

try {
  await api("/auth/verify-email", { method: "POST", body: JSON.stringify({ token }) });
  tampilkan("Email terverifikasi. Silakan login.");
} catch (e) {
  if (e instanceof ApiError && e.code === "invalid_verification_token") {
    tampilkan("Link tidak valid atau kedaluwarsa.");
    tampilkanFormKirimUlang();
    tampilkanLinkKeLogin();
  }
}
```

Tambahkan di `<head>` halaman ini:

```html
<meta name="referrer" content="no-referrer">
```

Kedua langkah (menghapus token dari URL dan `no-referrer`) mencegah token tersimpan di riwayat browser atau bocor lewat header `Referer` ke script atau gambar pihak ketiga.

Saat mendapat 400, tampilkan juga link ke login. Bisa saja email sudah terverifikasi sebelumnya (link diklik dua kali).

## Kirim ulang verifikasi

```ts
await api("/auth/resend-verification", { method: "POST", body: JSON.stringify({ email }) });
tampilkan("Kalau akun perlu verifikasi, email baru sudah dikirim");
```

Ada jeda minimal 60 detik antar pengiriman per akun. Nonaktifkan tombol selama 60 detik setelah diklik.

## Halaman `/forgot-password`

```ts
await api("/auth/forgot-password", { method: "POST", body: JSON.stringify({ email }) });
tampilkan("Kalau email terdaftar, link reset sudah dikirim");
```

Selalu tampilkan pesan yang sama.

## Halaman `/reset-password`

Link di email: `WEB_ORIGIN/reset-password?token=xxx`. Perlakuannya sama seperti halaman verifikasi: hapus token dari URL dan pasang `no-referrer`.

```ts
await api("/auth/reset-password", {
  method: "POST",
  body: JSON.stringify({ token, newPassword }),
});
tampilkan("Password berhasil diganti. Silakan login.");
```

Field "konfirmasi password" cukup dicek di frontend. `invalid_reset_token` → "Link tidak valid atau kedaluwarsa", plus tombol minta link baru.

Setelah reset, **semua sesi dicabut**. User harus login ulang di semua perangkat.

## Profil & pengaturan akun

```ts
const { data: me } = await api<{ data: Profile }>("/auth/me");

if (me.hasPassword) tampilkanFormGantiPassword();
else tampilkanTombol("Buat password", () => kirimLupaPassword(me.email));

if (me.providers.includes("GOOGLE")) tampilkan("Terhubung dengan Google");
```

- **Ganti password:** `POST /auth/change-password`. Perangkat ini tetap login (cookie baru dikirim), perangkat lain ter-logout.
- **Ubah profil:** `PATCH /auth/me`. Jangan kirim body kosong.
- **Logout:** `POST /auth/logout`, lalu bersihkan state user di frontend.
- **Logout semua perangkat:** `POST /auth/logout-all`.

## Menampilkan error validasi

```ts
catch (e) {
  if (e instanceof ApiError && e.code === "validation_failed") {
    for (const [field, messages] of Object.entries(e.fields ?? {})) {
      setFieldError(field, terjemahkan(messages[0]));
    }
  }
}
```

Pesan khusus di `fields` yang perlu diterjemahkan: `password_too_short`, `password_too_long`, `password_same_as_current`. Pesan lain berasal dari Zod (bahasa Inggris).

## Peta halaman frontend yang dibutuhkan

| Path frontend | Dipakai oleh |
|---|---|
| `/login` | Link di email "Percobaan pendaftaran" |
| `/verify-email` | Link verifikasi email |
| `/forgot-password` | Link di email "Password telah diganti" |
| `/reset-password` | Link reset password |
| `/set-password` | Link aktivasi akun staf baru ([21](21-multi-tenant.md)) |
| `/t/:qrToken` | URL di QR meja: menu pelanggan ([23](23-katalog-menu.md)) |

Path email ditulis di `src/modules/auth/auth.emails.ts`, dan URL QR meja di `src/modules/table/table.service.ts` (`qrUrl`). Kalau path di frontend berbeda, ubah di file itu.

## Aplikasi Qrave

Selain halaman akun di atas, frontend Qrave terdiri dari beberapa aplikasi. Detail endpoint ada di dokumen domain masing-masing.

| Aplikasi | Pengguna | Endpoint utama | Realtime |
|---|---|---|---|
| Menu QR pelanggan | Pelanggan (tanpa login) | `/public/tables/:qrToken` (menu, buat order, bayar online, status) | Tidak |
| Kasir (POS) | Kasir, manajer | Menu outlet, order, pembayaran, `orders?needsAttention=true`, tanda habis, refund tunai (manajer) | Room kasir |
| Layar dapur (KDS) | Staf dapur, manajer | Tiket dapur, status item, item tidak tersedia | Room dapur |
| Dashboard pemilik | Owner/admin business, manajer | Business, outlet, katalog, harga, staf, langganan, saldo, rekening, penarikan, laporan | Tidak |
| Panel super admin | Super admin Qrave | `/admin/*` | Tidak |

### Aturan tambahan untuk Qrave

- **Uang adalah string** (`"20000"`). Tampilkan dengan format rupiah; kalau perlu menghitung, pakai library desimal, bukan `Number` + float.
- **Akses ditolak tampil sebagai 404** untuk data milik tenant lain, dan **403** untuk peran yang kurang atau paket yang tidak punya fitur (`plan_feature_unavailable`, `plan_limit_reached`). Tampilkan ajakan upgrade untuk dua kode terakhir.
- **Pembayaran online:** respons checkout berisi `redirectUrl` dan `snapToken`. Dengan Midtrans, `snapToken` bisa dipakai untuk popup Snap. Dengan DOKU, `snapToken` bernilai `null`, jadi arahkan pelanggan ke `redirectUrl`. Setelah pelanggan kembali, panggil endpoint status pembayaran (backend ikut mengecek ke gateway bila masih pending). Lihat [25](25-pembayaran-gateway.md).
- **Invoice langganan:** setelah pembayaran langganan lunas, status pembayaran berisi `invoice: { id, number }`. Halaman "Langganan" menampilkan daftar `GET /businesses/:id/subscription/invoices`. Detail invoice (`.../invoices/:invoiceId`) dirender jadi halaman cetak; PDF lewat "Simpan sebagai PDF" di browser, backend tidak membuat PDF. Sembunyikan bagian penerbit bila `issuer` `null`. Lihat [22](22-paket-langganan.md#invoice-langganan).
- **Menu habis:** produk dan varian punya `soldOut`. Tetap tampilkan, tapi nonaktifkan tombol pesan. Pesanan berisi item habis ditolak `400 invalid_order_items` dengan `fields["items.N.productId" | "items.N.variantId"] = ["sold_out"]`.
- **Hapus akun:** halaman profil → `POST /auth/otp { purpose: "ACCOUNT_DELETION" }` → isi kode → `POST /auth/me/deletion`. `409 account_has_business` → arahkan ke "tutup usaha" untuk usaha di `fields.businesses`. Setelah 202, sesi sudah habis: arahkan ke halaman login. Login yang mengembalikan `deletionCancelled: true` → tampilkan "penghapusan akun dibatalkan". Lihat [33](33-hapus-akun-data-pribadi.md).
- **Tutup usaha:** tampilkan `GET /businesses/:id/close-check` dulu; tombol tutup aktif hanya bila `closable: true`. Layar realtime menerima `business:closed`.
- **Business disuspend:** `403 business_suspended` dari endpoint business/outlet mana pun, atau `suspended: true` di `GET /businesses` → tampilkan halaman "usaha dinonaktifkan, hubungi dukungan" alih-alih error umum. Layar realtime menerima `business:suspended`. Lihat [28](28-panel-super-admin.md#suspend-business).
- **Shift kasir:** saat aplikasi kasir dibuka, cek `GET /outlets/:outletId/shifts/current`. `null` → minta kasir membuka shift (modal awal). Bayar/refund tunai mendapat `409 shift_not_open` bila shift ditutup di perangkat lain. Kasir menghitung buta (`blind: true`). Lihat [32](32-shift-kasir.md).
- **Open bill & diskon:** tambahan pesanan dine-in sebelum bayar lewat `POST .../orders/:orderId/items` (pakai `Idempotency-Key`). Diskon lewat `PUT .../orders/:orderId/discount`, hanya MANAGER. Tampilkan `discountAmount` dan `total` dari respons, jangan dihitung sendiri. Lihat [24](24-order-kasir-dapur.md#tambah-item-open-bill).
- **Cetak struk:** panggil `POST /outlets/:outletId/orders/:orderId/receipt` sekali per cetak fisik, lalu cetak `data.text` (monospace, `charsPerLine` karakter) lewat browser atau printer thermal. Slip dapur: `GET .../kitchen-slip`. Lihat [31](31-struk-cetak.md).
- **Kirim ulang tanpa dobel:** saat membuat order, mencatat pembayaran, refund tunai, atau order QR, buat `Idempotency-Key` (mis. `crypto.randomUUID()`) **sekali saat tombol ditekan**, simpan bersama aksinya, dan pakai key yang sama untuk setiap percobaan ulang (timeout, jaringan putus). Jangan buat key baru per percobaan. Header `Idempotent-Replayed: true` berarti aksi itu sudah tercatat sebelumnya. Lihat [10](10-referensi-api.md#header-idempotency-key-aman-dikirim-ulang).
- **Realtime:** setelah socket tersambung (termasuk tersambung ulang), muat ulang data lewat REST (tiket dapur, `orders?needsAttention=true`), karena event selama koneksi putus tidak dikirim ulang. Lihat [29](29-realtime.md).
