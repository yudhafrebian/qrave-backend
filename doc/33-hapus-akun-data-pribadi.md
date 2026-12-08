# 33 · Hapus Akun, Tutup Usaha & Data Pribadi

## Gambaran besar

UU No. 27 Tahun 2022 tentang Pelindungan Data Pribadi (UU PDP) memberi pengguna hak meminta data pribadinya dihapus. Di sisi lain, pembukuan transaksi wajib disimpan (UU KUP: 10 tahun), dan order, pembayaran, saldo, serta audit log saling menunjuk ke user yang membuatnya.

Karena itu Qrave **menganonimkan** akun, bukan menghapus barisnya:

- Data yang menunjuk ke orangnya (nama, email, foto, password, akun Google, token, IP) dihapus atau diganti.
- Data transaksi tetap ada, tapi pembuatnya tercatat sebagai "Pengguna dihapus".

Ada tiga bagian:

| Bagian | Siapa | Kode |
|---|---|---|
| Hapus akun | Semua user kecuali `SUPER_ADMIN` | `src/modules/account/` |
| Tutup usaha | OWNER business | `src/modules/business/` (`closeBusiness`) |
| Retensi data pribadi | Job otomatis | `purgeExpiredPersonalData` di `src/modules/account/account.service.ts` |

Konstanta ada di `account.service.ts`: `ACCOUNT_DELETION_GRACE_DAYS = 30` dan `PERSONAL_DATA_RETENTION_DAYS = 365`.

> Ini implementasi teknis. Isi kebijakan privasi dan lama penyimpanan data sebaiknya dicek konsultan hukum.

## Hapus akun

```
POST /auth/otp { purpose: "ACCOUNT_DELETION" }   → kode 6 digit ke email
POST /auth/me/deletion { otpCode }               → 202, akun terkunci
      │
      ├─ login lagi dalam 30 hari → penghapusan BATAL, akun normal lagi
      │
      └─ 30 hari lewat → job menganonimkan akun
```

### Meminta

`POST /auth/me/deletion` (login wajib).

```json
{ "otpCode": "123456" }
```

**202**:

```json
{ "success": true, "data": { "deletionRequestedAt": "…", "deletionScheduledAt": "…" } }
```

Efeknya langsung:

- Semua refresh token dicabut dan cookie sesi dihapus di respons ini.
- Request berikutnya dengan access token lama → `401` (`requireAuth` menolak akun yang menunggu dihapus).
- Koneksi realtime user diputus.
- Email "Penghapusan akun dijadwalkan" berisi tanggal penghapusan.
- Audit `user.deletion-request`.

| Kondisi | Hasil |
|---|---|
| User adalah `SUPER_ADMIN` | `403 cannot_delete_super_admin` (mencegah platform kehilangan semua admin) |
| Masih OWNER business yang belum ditutup | `409 account_has_business`, `fields.businesses` = `[{ id, name, active }]`. Tutup dulu usahanya |
| Kode salah / kedaluwarsa / untuk tujuan lain | `400 otp_invalid` (aturan OTP sama dengan penarikan dana) |
| `otpCode` bukan 6 digit | `400 validation_failed` |

ADMIN business dan staf outlet bisa langsung menghapus akunnya. Keanggotaannya dihapus saat akun dianonimkan.

OWNER business yang sedang **disuspend** tidak bisa menutup usahanya sendiri (semua endpoint business menjawab `403 business_suspended`), jadi tidak bisa menghapus akun. Permintaannya ditangani tim dukungan.

### Membatalkan

Cukup **login lagi** (password atau Google) sebelum tanggal penghapusan. Kolom jadwal dikosongkan, audit `user.deletion-cancel` ditulis, dan email "Penghapusan akun dibatalkan" dikirim.

Respons login punya field `deletionCancelled`:

```json
{ "success": true, "code": "login_success", "data": { "id": "…", "email": "…", "name": "…", "role": "USER", "deletionCancelled": true } }
```

`true` → tampilkan pemberitahuan "Penghapusan akun dibatalkan". Login biasa selalu `false`.

Kenapa login, bukan tombol "batal"? Akun terkunci selama masa tunggu, jadi tidak ada sesi untuk menekan tombol. Login membuktikan pemilik akun masih menginginkannya. Kalau yang login ternyata orang lain, email pembatalan memberi tahu pemilik aslinya.

### Saat jatuh tempo (job)

`runAccountDeletions()` berjalan di setiap tick scheduler (lihat [30 · Job Terjadwal](30-job-terjadwal.md)). Per user, dalam satu transaction dengan baris user dikunci:

| Data | Perlakuan |
|---|---|
| `email` | `deleted-<id>@deleted.invalid` (email asli bisa dipakai mendaftar lagi) |
| `name` | `Pengguna dihapus` |
| `avatarUrl`, `passwordHash`, `emailVerifiedAt` | `null` |
| `active` / `deletedAt` | `false` / waktu penghapusan |
| `RefreshToken`, `OAuthAccount`, `VerificationToken`, `OneTimeCode` | Dihapus |
| `BusinessMember`, `OutletMember` | Dihapus |
| `AuditLog` milik user | `ipAddress` & `userAgent` dikosongkan. Email asli di `oldValues`/`newValues` diganti `[dihapus]` |
| Order, pembayaran, refund, shift, penarikan | **Tetap**, `createdById` dan sejenisnya tetap menunjuk ke baris user yang sudah anonim |

Setelah commit, email terakhir "Akun kamu sudah dihapus" dikirim ke alamat asli. Audit `user.delete` dengan `actorType: SYSTEM`.

Pengaman: kalau user ternyata masih OWNER business yang belum ditutup (seharusnya tidak mungkin), user dilewati dan dicatat di log (`skipped`).

Super admin tidak bisa mengaktifkan akun yang sudah dihapus: `PATCH /admin/users/:id/status` → `409 user_deleted`. `GET /admin/users` menampilkan `deletionScheduledAt` dan `deletedAt`.

## Tutup usaha

Penutupan **permanen** oleh OWNER. Beda dengan suspend oleh super admin ([28](28-panel-super-admin.md#suspend-business)):

| | Suspend | Tutup |
|---|---|---|
| Oleh | Super admin | OWNER |
| Bisa dibuka lagi | Ya (unsuspend) | Tidak |
| Anggota mengakses | `403 business_suspended` | `404` (business dianggap tidak ada) |
| `GET /businesses` | Muncul dengan `suspended: true` | Tidak muncul |
| Langganan | Tetap berjalan | Dibatalkan (`CANCELLED`) |
| Kolom | `active = false`, `suspendedAt` | `active = false`, `closedAt` |

Constraint database `Business_closed_inactive_check` menjamin business yang ditutup selalu `active = false`.

### Cek syarat

`GET /businesses/:businessId/close-check` (OWNER):

```json
{
  "closable": false,
  "blockers": {
    "balances": [{ "outletId": "…", "outletName": "Pusat", "availableBalance": "15000", "pendingBalance": "0" }],
    "pendingWithdrawals": 0,
    "openShifts": 1,
    "pendingPayments": 0
  }
}
```

| Penghalang | Cara menyelesaikan |
|---|---|
| `balances`: saldo outlet tidak 0 (tersedia, tertahan, atau minus) | Tunggu saldo tertahan cair, lalu tarik semuanya. Sisa di bawah minimal penarikan atau saldo minus → hubungi tim dukungan |
| `pendingWithdrawals`: penarikan `PENDING`/`PROCESSING` | Tunggu diproses super admin |
| `openShifts`: shift kasir terbuka | Tutup shift ([32](32-shift-kasir.md)) |
| `pendingPayments`: pembayaran online masih menunggu | Tunggu selesai atau kedaluwarsa |

### Menutup

```
POST /auth/otp { purpose: "BUSINESS_CLOSE" }
POST /businesses/:businessId/close { "confirmName": "Kopi Senja", "otpCode": "123456" }
```

`confirmName` harus sama dengan nama business (tidak peka huruf besar), supaya tidak salah menutup business lain.

| Kondisi | Hasil |
|---|---|
| Berhasil | `200`, `data` = `{ id, name, active: false, closedAt }` |
| Nama tidak cocok | `400 validation_failed`, `fields.confirmName: ["mismatch"]` (dicek sebelum OTP, kode tidak terpakai) |
| Ada penghalang | `409 business_not_closable`, `fields` = isi `blockers` |
| Kode salah | `400 otp_invalid` |
| Bukan OWNER | `403` (ADMIN), `404` (staf outlet / orang luar) |

Di dalam transaction: baris business dikunci, penghalang dicek ulang, OTP dipakai, business ditutup, langganan aktif dibatalkan, audit `business.close`. Setelah commit: layar realtime menerima `business:closed` dan dikeluarkan dari room, owner menerima email.

Yang terjadi pada business yang ditutup:

- Semua endpoint business/outlet → `404`. Menu & order QR → `404`.
- Super admin tidak bisa suspend/unsuspend atau mengaktifkan paket: `409 business_closed`. Detail & daftar di panel admin menampilkan `closedAt`.
- Data (order, laporan, audit) tetap tersimpan.
- Owner boleh membuat business baru.

## Retensi data pribadi

`purgeExpiredPersonalData()` berjalan di setiap tick:

| Data | Setelah | Perlakuan |
|---|---|---|
| `Order.customerName` (nama pelanggan QR/kasir) | 365 hari | Dikosongkan |
| `AuditLog.ipAddress`, `userAgent` | 365 hari | Dikosongkan |
| `RefreshToken` kedaluwarsa / dicabut | 30 hari | Dihapus (menyimpan IP & user agent) |

Order lama tetap utuh untuk laporan; hanya nama pelanggannya hilang. Struk order lama yang dicetak ulang tidak lagi memuat nama pelanggan.

## Yang belum ada

- **Unduh data pribadi** (hak akses pengguna). Sementara, permintaan ditangani manual oleh tim dukungan.
- **Pindah kepemilikan business.** OWNER yang ingin berhenti tapi usahanya tetap jalan belum bisa menyerahkan ke orang lain.
- **Hapus akun oleh super admin** atas permintaan lewat email.
- **Dokumen hukum**: kebijakan privasi dan syarat & ketentuan, di luar backend.

## Test

`tests/account-deletion.test.ts`: jadwal 30 hari, sesi mati, batal lewat login, owner yang masih punya usaha, super admin, OTP salah, anonimisasi oleh job (transaksi tetap, email di audit diganti, email asli bisa daftar lagi), akun terhapus tidak bisa diaktifkan, syarat tutup usaha, nama tidak cocok, penutupan berhasil, OTP sekali pakai, retensi data pribadi.

Postman: folder **29. Tutup Usaha & Hapus Akun** (memakai business uji terpisah; hapus akun sungguhan tidak dijalankan).
