# 21 · Multi-Tenant, Role & Staf

## Gambaran besar

Satu akun user bisa memiliki atau bekerja di beberapa usaha. Datanya tersusun dua tingkat:

```
Business (usaha, mis. "Kopi Senja")         ← punya paket langganan, menu master
  ├── BusinessMember  (OWNER / ADMIN)       ← akses ke SEMUA outlet business ini
  └── Outlet (cabang, mis. "JKT-01")
        └── OutletMember (MANAGER / CASHIER / KITCHEN_STAFF)  ← akses ke outlet ini saja
```

Akses ke data tenant **selalu** lewat keanggotaan. Tidak ada filter "milik siapa" yang ditulis manual di tiap endpoint: middleware di `src/middlewares/tenant.ts` memuat konteks business/outlet dari URL, memastikan user anggota, lalu mengisi `req.business` / `req.outlet`.

| Aturan | Isi |
|---|---|
| Bukan anggota | **404 `not_found`**, bukan 403. Orang luar tidak bisa tahu apakah business/outlet itu ada |
| Anggota, tapi role kurang | **403 `forbidden`** |
| Business atau outlet nonaktif (`active = false`) | 404, juga untuk anggotanya |
| Id di URL bukan UUID | 404 |
| Belum login | 401 `unauthenticated` |
| Super admin | Tidak otomatis lolos. Middleware tenant hanya memeriksa keanggotaan. Super admin memakai endpoint `/admin` (lihat [28 · Panel Super Admin](28-panel-super-admin.md)) |

## Role

Ada tiga jenis role yang berbeda tempatnya:

| Role | Tempat | Nilai | Arti |
|---|---|---|---|
| Global | `User.role` | `SUPER_ADMIN`, `USER` | Pengelola platform Qrave vs user biasa. Lihat [08 · Otorisasi & Admin](08-otorisasi-admin.md) |
| Business | `BusinessMember.role` | `OWNER`, `ADMIN` | Pemilik dan pengelola usaha. Akses ke semua outlet business itu |
| Outlet | `OutletMember.role` | `MANAGER`, `CASHIER`, `KITCHEN_STAFF` | Staf satu outlet |

- **OWNER hanya satu**, yaitu pembuat business. Lewat API hanya bisa menambah `ADMIN`. OWNER tidak bisa dihapus (`403 cannot_remove_owner`).
- Satu user hanya punya satu baris keanggotaan per business (`@@unique([businessId, userId])`) dan satu per outlet (`@@unique([outletId, userId])`).
- User yang sudah OWNER/ADMIN **tidak perlu** (dan tidak bisa) jadi anggota outlet di business yang sama: `409 already_business_member`.
- Saat user dijadikan ADMIN, keanggotaan outlet lamanya di business itu dihapus, karena ADMIN sudah punya akses ke semua outlet.

## Middleware

Urutan pemasangan selalu: `requireAuth` → `load...Context` → `require...Role` (opsional) → `requireFeature` (opsional).

| Middleware | Parameter URL | Yang dilakukan |
|---|---|---|
| `loadBusinessContext` | `:businessId` | Cari `BusinessMember` milik user. Tidak ada → 404. Business disuspend → `403 business_suspended`. Mengisi `req.business = { id, role }` |
| `loadOutletContext` | `:outletId` | Outlet & business harus aktif. User harus OWNER/ADMIN business pemilik outlet **atau** anggota outlet. Tidak keduanya → 404. Anggota outlet/business yang disuspend → `403 business_suspended`. Mengisi `req.outlet = { id, businessId, timezone, role }`, dan `req.business` bila user anggota business |
| `requireBusinessRole(...roles)` | - | Role business tidak termasuk → 403. Di route outlet, staf outlet (tanpa `req.business`) → 403 |
| `requireOutletRole(...roles)` | - | **OWNER/ADMIN business pemilik outlet selalu lolos.** Selain itu, role outlet harus termasuk daftar → 403 |
| `requireFeature(feature)` | - | Cek flag fitur paket business. Tidak ada → `403 plan_feature_unavailable` dengan `fields: { feature: [...] }`. Lihat [22 · Paket & Langganan](22-paket-langganan.md) |

Contoh dari `outlet.routes.ts`:

```ts
const manager = requireOutletRole("MANAGER");            // OWNER/ADMIN juga lolos
const businessAdmin = requireBusinessRole("OWNER", "ADMIN");

router.patch("/:outletId", loadOutletContext, businessAdmin, ...);
router.get("/:outletId/members", loadOutletContext, manager, ...);
```

Akibat aturan "anggota business lolos cek role outlet", `requireOutletRole("MANAGER")` di praktiknya berarti "MANAGER outlet, atau OWNER/ADMIN business".

Logika akses outlet ada di `resolveOutletAccess(userId, outletId)`. Fungsi yang sama dipakai koneksi realtime (Socket.IO), jadi aturannya sama persis. Lihat [29 · Realtime](29-realtime.md).

### Kenapa 404, bukan 403, untuk orang luar?

Kalau orang luar mendapat 403, dia tahu id itu ada. Dengan 404, business milik orang lain tidak bisa dibedakan dari id yang memang tidak ada. Perilaku ini diuji di `tests/tenant.test.ts` ("business milik orang lain → 404, bukan 403").

Pengecualian: **anggota** business yang disuspend super admin mendapat `403 business_suspended`. Mereka sudah tahu business itu ada, dan frontend perlu alasan yang jelas untuk menampilkan halaman "usaha dinonaktifkan". Lihat [28 · Panel Super Admin](28-panel-super-admin.md#suspend-business).

### Kenapa lupa memuat konteks dianggap bug?

`requireBusinessRole` / `requireOutletRole` yang dipasang tanpa `load...Context` melempar `Error` biasa (jadi 500), bukan 403. Ini kesalahan developer saat menulis route, jadi sengaja dibuat terlihat. Pengecualian: di route outlet, staf outlet memang tidak punya `req.business`, sehingga `requireBusinessRole` cukup menjawab 403.

## Business

| Method | Path | Akses | Catatan |
|---|---|---|---|
| `POST` | `/businesses` | Login | Membuat business + OWNER (pembuat) + subscription FREE dalam satu transaction. 201. OWNER business yang disuspend → `403 owner_business_suspended` |
| `GET` | `/businesses` | Login | Daftar business tempat user jadi anggota business atau anggota salah satu outletnya. Tiap item punya `suspended` (true = disuspend super admin) |
| `GET` | `/businesses/:businessId` | Anggota business | Detail + `entitlement` (paket aktif) + `myRole` |
| `PATCH` | `/businesses/:businessId` | OWNER, ADMIN | Minimal satu field. `null` mengosongkan field opsional |
| `GET` | `/businesses/:businessId/outlets` | OWNER, ADMIN | Paginated. Query: `search` (nama atau kode), `active=true\|false`. Tanpa `active`, outlet nonaktif ikut tampil |
| `POST` | `/businesses/:businessId/outlets` | OWNER, ADMIN | Cek kuota outlet. Outlet baru otomatis mendapat saldo 0 dan charge setting default (`NONE`) |
| `PATCH` | `/businesses/:businessId/outlets/:outletId/status` | OWNER, ADMIN | Body `{ active }`. Mengaktifkan lagi dicek kuota outlet |
| `GET` | `/businesses/:businessId/close-check` | OWNER | Syarat tutup usaha |
| `POST` | `/businesses/:businessId/close` | OWNER | Tutup permanen (`confirmName` + OTP). Setelahnya business → 404 untuk semua anggota dan hilang dari `GET /businesses`. Lihat [33](33-hapus-akun-data-pribadi.md#tutup-usaha) |

`POST /businesses`:

```json
{ "name": "Kopi Senja", "legalName": "PT Senja", "phone": "0812...", "email": "halo@senja.id", "address": "..." }
```

Hanya `name` (2–100 karakter) yang wajib. Slug dibuat otomatis dari nama + 6 karakter hex acak, mis. `kopi-senja-3f9a1c`.

`GET /businesses` mengembalikan `role` business (`null` bila user hanya staf outlet) dan daftar outlet. OWNER/ADMIN melihat semua outlet; staf hanya outlet tempat dia jadi anggota, lengkap dengan role outletnya:

```json
{
  "success": true,
  "data": [
    {
      "id": "…", "name": "Kopi Senja", "slug": "kopi-senja-3f9a1c", "role": null,
      "outlets": [{ "id": "…", "name": "Senja Kemang", "code": "JKT-01", "role": "CASHIER" }]
    }
  ]
}
```

`POST /businesses/:businessId/outlets`:

```json
{ "name": "Senja Kemang", "code": "JKT-01", "timezone": "Asia/Jakarta" }
```

`code` diubah ke huruf besar, hanya huruf, angka, dan `-` (2–20 karakter), unik per business (duplikat → `409 conflict`). `timezone` default `Asia/Jakarta` dan harus nama timezone IANA yang valid.

### Kenapa aktif/nonaktif outlet lewat path business?

Outlet nonaktif tidak bisa diakses lagi lewat `/outlets/:outletId` (`loadOutletContext` → 404). Jadi untuk mengaktifkannya kembali, endpoint harus memakai konteks business.

## Menambah anggota

### ADMIN business

| Method | Path | Akses | Catatan |
|---|---|---|---|
| `GET` | `/businesses/:businessId/members` | OWNER, ADMIN | |
| `POST` | `/businesses/:businessId/members` | OWNER | Body `{ email }`. Selalu menjadi `ADMIN`. 201 |
| `DELETE` | `/businesses/:businessId/members/:memberId` | OWNER | OWNER tidak bisa dihapus. 204 |

User **harus sudah terdaftar dan aktif**. Kalau tidak: `404 user_not_found` (`fields.email = ["not_registered"]`). Sudah anggota: `409 already_member`.

### Staf outlet

| Method | Path | Akses | Catatan |
|---|---|---|---|
| `GET` | `/outlets/:outletId/members` | MANAGER (+ OWNER/ADMIN) | Paginated. Query: `search` (nama atau email), `role` |
| `POST` | `/outlets/:outletId/members` | MANAGER (+ OWNER/ADMIN) | Body `{ email, role, name? }`. 201, respons berisi `accountCreated` |
| `POST` | `/outlets/:outletId/members/:memberId/resend-setup` | MANAGER (+ OWNER/ADMIN) | Kirim ulang link buat password. 204 |
| `PATCH` | `/outlets/:outletId/members/:memberId` | MANAGER (+ OWNER/ADMIN) | Body `{ role }` |
| `DELETE` | `/outlets/:outletId/members/:memberId` | MANAGER (+ OWNER/ADMIN) | 204 |

Aturan:

| Aturan | Error |
|---|---|
| MANAGER hanya boleh mengelola `CASHIER` dan `KITCHEN_STAFF`. Menambah, mengubah ke/dari, atau menghapus `MANAGER` khusus OWNER/ADMIN business | `403 forbidden`, `fields.role = ["manager_requires_business_admin"]` |
| Email belum terdaftar dan `name` kosong | `400 validation_failed`, `fields.name = ["required_for_new_account"]` |
| Email terdaftar tapi akun nonaktif | `404 user_not_found` |
| User sudah OWNER/ADMIN business ini | `409 already_business_member` |
| User sudah anggota outlet ini | `409 already_member` |
| Kuota user paket habis | `403 plan_limit_reached` |

```json
{ "email": "kasir@senja.id", "role": "CASHIER", "name": "Budi" }
```

## Akun staf baru (buat password lewat email)

Owner atau manager tidak pernah memegang password staf. Kalau email staf belum terdaftar, akun dibuatkan tanpa password, lalu staf membuat password sendiri.

```
1. POST /outlets/:outletId/members dengan email baru + name
2. Dalam satu transaction: buat User (tanpa password, email belum terverifikasi),
   cek keanggotaan, cek kuota user, buat OutletMember, tulis audit.
   Gagal di langkah mana pun (mis. kuota habis) → akun ikut di-rollback
3. SETELAH commit: kirim email "Aktifkan akun kamu"
   link = {WEB_ORIGIN}/set-password?token=…   (berlaku 7 hari)
4. Halaman frontend /set-password memanggil POST /auth/reset-password { token, newPassword }
5. Password tersimpan, email otomatis dianggap terverifikasi → staf bisa login
```

- Token link adalah token `PASSWORD_RESET` biasa dengan umur 7 hari (`ACCOUNT_SETUP_TTL_DAYS`), jadi tidak ada endpoint khusus. Lihat [06 · Lupa & Reset Password](06-lupa-reset-password.md).
- Sebelum membuat password, login staf gagal dengan `401`.
- Email sudah terdaftar → user langsung jadi anggota, namanya tidak diubah, dan tidak ada email aktivasi.
- **Kirim ulang** (`resend-setup`): token baru dibuat dan link lama tidak berlaku. Jeda minimal 1 menit (`429 too_many_requests`). Kalau staf sudah aktif (sudah punya password, sudah verifikasi email, atau sudah login Google) → `409 account_already_active`.

Postman: folder **5. Outlet Member** (tambah staf), **19. Aktivasi Akun Staf (manual)** (alur buat password), **20. Uji Peran Staf**.

### Kenapa email dikirim setelah commit?

Kalau email dikirim di dalam transaction lalu transaction gagal (mis. kuota habis), staf menerima link untuk akun yang tidak pernah tersimpan.

## Batas paket: outlet & user

Kuota berasal dari paket aktif business (`limits.maxOutlets`, `limits.maxUsers`, `null` = tanpa batas). Lihat tabel paket di [22 · Paket & Langganan](22-paket-langganan.md).

| Fungsi (`plan.service.ts`) | Dipanggil saat | Yang dihitung |
|---|---|---|
| `assertCanAddOutlet` | Membuat outlet, mengaktifkan lagi outlet | Outlet **aktif** saja. Outlet nonaktif tidak dihitung |
| `assertCanAddUser` | Menambah ADMIN business, menambah staf outlet | User **unik** di business: anggota business + anggota semua outletnya. User yang sudah terhitung (mis. sudah staf di outlet lain) tidak menambah kuota |

Melewati batas → `403 plan_limit_reached`, `fields` berisi `{ "outlets": ["max_1"] }` atau `{ "users": ["max_2"] }`.

Kedua fungsi wajib dipanggil **di dalam transaction yang sama** dengan pembuatan data. Mereka mengunci baris `Business` (`SELECT ... FOR UPDATE`) lebih dulu, sehingga request paralel untuk business yang sama antre dan kuota tidak bisa kebobolan.

Batas hanya dicek saat **menambah**. Kalau paket turun (mis. PRO habis menjadi FREE), outlet dan staf yang sudah ada tetap ada dan tetap bisa dipakai.

## Detail outlet & charge setting

| Method | Path | Akses | Catatan |
|---|---|---|---|
| `GET` | `/outlets/:outletId` | Semua anggota outlet + OWNER/ADMIN | Detail + `chargeSetting` aktif + `myRole` + `isBusinessAdmin` |
| `PATCH` | `/outlets/:outletId` | OWNER, ADMIN | `name`, `code`, `phone`, `address`, `timezone` |
| `GET` | `/outlets/:outletId/charge-setting` | Semua anggota outlet + OWNER/ADMIN | Kasir butuh untuk menghitung total |
| `PUT` | `/outlets/:outletId/charge-setting` | MANAGER (+ OWNER/ADMIN) | Mengganti pajak & service charge |

```json
{
  "tax": { "mode": "ADDED", "name": "PB1", "rate": 10 },
  "serviceCharge": { "mode": "NONE" }
}
```

| Field | Aturan |
|---|---|
| `mode` | `NONE`, `INCLUDED`, atau `ADDED` |
| `mode = NONE` | `name` dan `rate` dikosongkan otomatis (`null`, `0`) |
| `mode` selain `NONE` | `name` wajib (maks. 50 karakter), `rate` > 0 |
| `rate` | Persen 0–100, maksimal 2 angka desimal (kolom `Decimal(5,2)`) |

Setting lama **tidak pernah diedit**. `PUT` menutup setting yang berjalan (`effectiveUntil = now`) lalu membuat setting baru mulai `now`, di bawah kunci outlet, sehingga periode tidak tumpang tindih dan histori tetap ada untuk laporan. Cara pajak dan service charge dihitung di order dijelaskan di [24 · Order, Kasir & Dapur](24-order-kasir-dapur.md).

Postman: folder **2. Business**, **3. Business Member**, **4. Outlet**, **6. Charge Setting**.

## Audit

Semua perubahan di atas ditulis ke `AuditLog` dalam transaction yang sama:

| Action | Kejadian |
|---|---|
| `business.create`, `business.update` | Business dibuat / diubah |
| `business-member.create`, `business-member.delete` | ADMIN ditambah / dihapus |
| `outlet.create`, `outlet.update`, `outlet.activate`, `outlet.deactivate` | Outlet |
| `outlet-member.create` (dengan `accountCreated`), `outlet-member.update`, `outlet-member.delete` | Staf outlet |
| `charge-setting.replace` | Pajak & service charge diganti |
