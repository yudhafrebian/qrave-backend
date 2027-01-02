# Dokumentasi Backend Qrave

Qrave adalah aplikasi SaaS pemesanan dan kasir untuk kafe dan restoran: pelanggan memesan lewat QR di meja, pesanan masuk ke kasir dan layar dapur, dan pembayaran bisa tunai di kasir atau online lewat payment gateway. Satu usaha (business) bisa punya banyak outlet, dengan paket langganan Free, Basic, dan Pro.

Backend ini dibangun di atas starter autentikasi (dokumen 01–20), lalu ditambah modul Qrave (dokumen 21–30). Dokumentasi ini menjelaskan cara memakai, cara kerja di balik layar, dan alasan keputusan desainnya.

## Untuk siapa

- **Developer backend** yang melanjutkan atau memelihara kode ini.
- **Developer frontend** yang membangun aplikasi pelanggan (menu QR), kasir, dapur, dashboard pemilik, dan panel super admin.

## Daftar isi

### Memulai
| # | Dokumen | Isi |
|---|---|---|
| 01 | [Memulai](01-memulai.md) | Persyaratan, instalasi, menjalankan pertama kali, checklist project baru |
| 02 | [Konfigurasi](02-konfigurasi.md) | Semua environment variable, file konfigurasi (`tsconfig`, `vercel.json`, Docker, Prisma) |
| 03 | [Arsitektur](03-arsitektur.md) | Struktur folder, lapisan kode, alur request, middleware, format respons |

### Fitur
| # | Dokumen | Isi |
|---|---|---|
| 04 | [Autentikasi & Sesi](04-autentikasi-sesi.md) | Login, access token, refresh token, rotation, deteksi pencurian, logout |
| 05 | [Registrasi & Verifikasi Email](05-registrasi-verifikasi-email.md) | Register, verifikasi, kirim ulang, anti user enumeration |
| 06 | [Lupa & Reset Password](06-lupa-reset-password.md) | Forgot password, reset password, change password |
| 07 | [Login Google](07-login-google.md) | Setup Google Cloud, alur verifikasi, penautan akun, testing tanpa frontend |
| 08 | [Otorisasi & Admin](08-otorisasi-admin.md) | Role, `requireRole`, modul admin |
| 09 | [Profil](09-profil.md) | `GET /me` dan `PATCH /me` |

### Referensi
| # | Dokumen | Isi |
|---|---|---|
| 10 | [Referensi API](10-referensi-api.md) | Setiap endpoint: tipe body dan respons (TypeScript), error, rate limit |
| 11 | [Kode Error](11-kode-error.md) | Daftar lengkap kode error dan artinya |
| 12 | [Email](12-email.md) | Mailer SMTP, setup Brevo, template Handlebars, deliverability |
| 13 | [Database](13-database.md) | Skema, relasi, migrasi, seed, Prisma 7 |
| 14 | [Keamanan](14-keamanan.md) | Model ancaman dan perlindungan yang diterapkan |

### Operasional
| # | Dokumen | Isi |
|---|---|---|
| 15 | [Testing](15-testing.md) | Test otomatis (Jest + Supertest), Postman |
| 16 | [Deployment](16-deployment.md) | Build, production, Vercel, checklist go-live, CI GitHub Actions |
| 17 | [Integrasi Frontend](17-integrasi-frontend.md) | Cara frontend memanggil API, refresh otomatis, halaman verifikasi/reset |
| 18 | [Mengembangkan](18-mengembangkan.md) | Menambah module, template email, role, provider OAuth, fitur opsional |
| 19 | [Troubleshooting](19-troubleshooting.md) | Masalah yang pernah terjadi dan solusinya |
| 20 | [Catatan Kode](20-catatan-kode.md) | Penjelasan per file: keputusan penting yang dulu ditulis sebagai komentar |

### Qrave
| # | Dokumen | Isi |
|---|---|---|
| 21 | [Multi-tenant & Peran](21-multi-tenant.md) | Business, outlet, peran staf, akses 404/403, akun staf, batas paket |
| 22 | [Paket & Langganan](22-paket-langganan.md) | Free/Basic/Pro, fitur per paket, checkout langganan, invoice, aktivasi manual, masa tenggang, turun ke Free |
| 23 | [Katalog & Menu](23-katalog-menu.md) | Kategori, produk, varian, modifier, harga per outlet, meja & QR, tanda habis |
| 24 | [Order, Kasir & Dapur](24-order-kasir-dapur.md) | Order POS & QR, harga & pajak, tambah item (open bill), diskon manual, status, pembayaran manual, layar dapur, item tidak tersedia, refund tunai |
| 25 | [Pembayaran & Payment Gateway](25-pembayaran-gateway.md) | Adapter gateway (Midtrans, DOKU), webhook, bayar online order QR, antrean refund |
| 26 | [Saldo & Penarikan Dana](26-saldo-penarikan.md) | Ledger saldo outlet, settlement, rekening bank, penarikan dengan OTP email |
| 27 | [Laporan](27-laporan.md) | Laporan dasar (semua paket) dan lanjutan (Pro), ekspor CSV |
| 28 | [Panel Super Admin](28-panel-super-admin.md) | Dashboard, daftar business, suspend business, antrean refund, audit log |
| 29 | [Realtime](29-realtime.md) | Socket.IO: layar dapur & layar kasir, event dan payload |
| 30 | [Job Terjadwal](30-job-terjadwal.md) | Settlement saldo dan siklus langganan |
| 31 | [Struk & Slip Dapur](31-struk-cetak.md) | Pengaturan struk, struk/tagihan, cetak ulang (salinan), slip dapur, cara cetak di kasir |
| 32 | [Shift Kasir](32-shift-kasir.md) | Buka/tutup shift, kas masuk/keluar, kas sistem vs hitung, hitung buta |
| 33 | [Hapus Akun & Data Pribadi](33-hapus-akun-data-pribadi.md) | Hapus akun (UU PDP), tutup usaha, anonimisasi, retensi data pribadi |
| 34 | [Load Test](34-load-test.md) | Skenario jam ramai dengan k6, cara menjalankan, hasil tahap 1, temuan dan perbaikannya |
| 35 | [Deploy ke VPS](35-deploy-vps.md) | Docker Compose production (2 instance + PostgreSQL + Redis + Caddy HTTPS), deploy tanpa downtime, backup & restore |
| 36 | [Panduan Frontend](36-panduan-frontend.md) | Urutan pengerjaan frontend dari awal sampai rilis: fondasi, akun, dashboard, QR pelanggan, POS, KDS, langganan, saldo, laporan, super admin, checklist rilis |
| 37 | [Stok Barang Jadi](37-stok.md) | Stok per outlet, kapan berkurang dan kembali, restock & koreksi, pembatalan otomatis order QR |

## Ringkasan cepat

- **Stack:** Node.js, Express 5, TypeScript, Prisma 7 (driver adapter `pg`), PostgreSQL, Zod 4, Socket.IO, Nodemailer + Handlebars, Jest + Supertest.
- **Payment gateway:** Midtrans Snap (default) dan DOKU Checkout, lewat satu adapter. Lihat [25](25-pembayaran-gateway.md).
- **Base URL API:** `/api/v1`. Health check di `/api/health`.
- **Sesi:** cookie `httpOnly`. `access_token` (JWT, 15 menit) + `refresh_token` (acak, 30 hari, disimpan sebagai hash).
- **Wajib di setiap request non-GET:** header `X-Requested-With` (proteksi CSRF).
- **Format error:** `{ "error": { "code", "message", "fields"? } }`.
- **Format sukses:** `{ "success": true, "code"?, "message"?, "data"?, "meta"? }`.
- **Nominal uang:** dikirim sebagai **string** rupiah tanpa desimal, misalnya `"20000"` (kolom `Decimal` di database). Jangan dijumlahkan sebagai float di frontend.
- **Tanggal bisnis:** nomor order, laporan, dan tanda habis memakai **zona waktu outlet** (`Outlet.timezone`, default `Asia/Jakarta`).
