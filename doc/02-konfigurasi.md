# 02 · Konfigurasi

## Environment variable

Semua variabel divalidasi oleh Zod di `src/config/env.ts` saat aplikasi start. Jika ada yang tidak valid, proses langsung berhenti (`process.exit(1)`) dan menampilkan field mana yang bermasalah. Kode lain **tidak pernah** membaca `process.env` secara langsung, tetapi memakai objek `env` yang sudah tervalidasi dan bertipe.

File `.env` dimuat dengan `dotenv` (mode `quiet`). Variabel yang sudah ada di environment proses **tidak ditimpa** oleh `.env`. Ini penting untuk test (lihat [15-testing.md](15-testing.md)) dan deployment.

### Aplikasi

| Variabel | Wajib | Default | Keterangan |
|---|---|---|---|
| `NODE_ENV` | tidak | `development` | `development`, `production`, atau `test`. Memengaruhi flag cookie `secure`, format log, rate limit, dan cost bcrypt |
| `PORT` | tidak | `4000` | Port HTTP. Harus bilangan bulat positif (bukan `0`) |
| `APP_NAME` | tidak | `Vlairwitch App` | Nama aplikasi yang muncul di subjek dan isi email. Ganti default di kode untuk project baru |
| `WEB_ORIGIN` | tidak | `http://localhost:3000` | URL frontend. Dipakai untuk **CORS** (satu-satunya origin yang diizinkan) dan untuk **link di email** (`/verify-email`, `/reset-password`, `/login`, `/forgot-password`). Harus URL valid, tanpa garis miring di akhir |
| `SHUTDOWN_DRAIN_MS` | tidak | `0` | Saat SIGTERM, instance tetap melayani selama sekian ms sambil `/api/health` menjawab 503, agar load balancer memindahkan trafik dulu (0–60000). Produksi Docker memakai `5000`, lihat [35 · Deploy VPS](35-deploy-vps.md) |
| `TRUST_PROXY` | tidak | `0` | Jumlah proxy di depan aplikasi, diteruskan ke Express `trust proxy`. Lihat [penjelasan di bawah](#trust_proxy) |

### Database

| Variabel | Wajib | Default | Keterangan |
|---|---|---|---|
| `DATABASE_URL` | **ya** | | Connection string PostgreSQL. Dipakai aplikasi dan Prisma CLI |
| `DIRECT_URL` | tidak | | Koneksi langsung (non-pooler) untuk penyedia seperti Neon atau Supabase. Saat ini hanya divalidasi, belum dipakai kode |
| `DATABASE_POOL_SIZE` | tidak | `10` | Maksimal koneksi database per instance (1–200). Total semua instance harus di bawah `max_connections` PostgreSQL (default 100), sisakan untuk migrasi dan admin. Lihat [34 · Load test](34-load-test.md) |

### Autentikasi

| Variabel | Wajib | Default | Keterangan |
|---|---|---|---|
| `JWT_SECRET` | **ya** | | Kunci penandatangan access token (HS256). Minimal 32 karakter. Mengganti nilai ini membuat semua access token yang beredar langsung tidak valid (refresh token tetap berlaku, karena tidak memakai JWT) |
| `GOOGLE_CLIENT_ID` | **ya** | | Client ID OAuth Google. Dipakai sebagai `audience` saat memverifikasi ID token. Wajib tidak kosong walaupun belum memakai login Google |
| `GOOGLE_CLIENT_SECRET` | tidak | | **Tidak dipakai backend.** Hanya disimpan untuk testing lewat Google OAuth Playground |

### Email (SMTP)

| Variabel | Wajib | Default | Keterangan |
|---|---|---|---|
| `SMTP_HOST` | **ya** | | Host SMTP, misalnya `smtp-relay.brevo.com` |
| `SMTP_PORT` | tidak | `587` | `587` untuk STARTTLS, `465` untuk TLS langsung |
| `SMTP_SECURE` | tidak | `false` | `true` hanya untuk port 465. Ditulis sebagai string `"true"`/`"false"` |
| `SMTP_USER` | **ya** | | Login SMTP (di Brevo bentuknya `xxx@smtp-brevo.com`, **bukan** email akun) |
| `SMTP_PASS` | **ya** | | SMTP key (di Brevo diawali `xsmtpsib-`, **bukan** API key `xkeysib-`) |
| `MAIL_FROM` | **ya** | | Alamat pengirim, misalnya `"Nama App <no-reply@domain.com>"`. Alamatnya harus sudah diverifikasi di penyedia SMTP |

### Payment gateway

| Variabel | Wajib | Default | Keterangan |
|---|---|---|---|
| `PAYMENT_GATEWAY` | tidak | `midtrans` | Gateway untuk **checkout baru**: `midtrans`, `doku`, atau `piti`. Transaksi yang sudah ada tetap memakai gateway yang tercatat di kolom `provider`-nya. Lihat [25-pembayaran-gateway.md](25-pembayaran-gateway.md) |
| `PAYMENT_GATEWAY_SUBSCRIPTION` | tidak | ikut `PAYMENT_GATEWAY` | Gateway khusus checkout **langganan** (owner membayar Qrave): `midtrans`, `doku`, `piti` |
| `PAYMENT_GATEWAY_ORDER` | tidak | ikut `PAYMENT_GATEWAY` | Gateway khusus bayar online **order QR** (pelanggan membayar makanan): `midtrans`, `doku`, `piti`, atau `none` (dimatikan, pelanggan bayar di kasir). Lihat [25 · Memilih gateway](25-pembayaran-gateway.md#memilih-gateway) |
| `MIDTRANS_SERVER_KEY` | tidak | | Server key Midtrans. Tanpa nilai ini, gateway Midtrans dianggap belum dikonfigurasi (`503 payment_gateway_unavailable`). **Rahasia**: jangan di-commit |
| `MIDTRANS_IS_PRODUCTION` | tidak | `false` | `true` = API production Midtrans, `false` = sandbox |
| `DOKU_CLIENT_ID` | tidak | | Client ID DOKU (Back Office → API Keys), formatnya seperti `BRN-xxxx-xxxxxxxxxxxxx` |
| `DOKU_SECRET_KEY` | tidak | | Secret Key DOKU untuk signature HMAC (formatnya `SK-...`). **Rahasia** |
| `DOKU_IS_PRODUCTION` | tidak | `false` | `true` = `api.doku.com`, `false` = `api-sandbox.doku.com` |
| `PITI_SECRET_KEY` | tidak | | Secret key Piti (`lbp_test_…` atau `lbp_live_…`; mode ditentukan key). **Rahasia** |
| `PITI_WEBHOOK_SECRET` | tidak | | Secret webhook Piti (`whsec_…`). Kosong = webhook Piti ditolak 503. **Rahasia** |
| `PITI_RETURN_URL` | tidak | | URL https halaman frontend setelah pembeli membayar. Kosong = URL bawaan di dashboard Piti |
| `REDIS_URL` | tidak | – | `redis://…` atau `rediss://…`. Hanya untuk menjalankan **lebih dari satu instance** di belakang load balancer: rate limit, realtime, dan kunci job dibagi lewat Redis. Kosong = semua di memori proses. Lihat [16 · Banyak instance](16-deployment.md#banyak-instance-load-balancer) |
| `RUN_JOBS` | tidak | `true` | `false` = instance ini tidak menjalankan job terjadwal. Lihat [30](30-job-terjadwal.md) |
| `LOAD_TEST` | tidak | `false` | **Hanya untuk load test** (lokal/staging): payment gateway tiruan, email tidak dikirim, rate limit mati, dan log pemantau tiap 5 detik. Server menolak menyala bila `true` bersamaan dengan `NODE_ENV=production`. Lihat [34 · Load test](34-load-test.md) |

### Foto produk

| Variabel | Wajib | Default | Keterangan |
|---|---|---|---|
| `STORAGE_DRIVER` | tidak | `local` | `local` = folder di server, dilayani backend di `/media`. `s3` = object storage kompatibel S3 (Cloudflare R2, dll.). Lihat [23 · Foto produk](23-katalog-menu.md#foto-produk) |
| `MEDIA_LOCAL_DIR` | tidak | `uploads` | Folder untuk driver `local`, relatif terhadap folder kerja. Sudah di-`.gitignore`. Di Docker production: volume `media` (`/app/uploads`) |
| `MEDIA_BASE_URL` | bila `s3` | `http://localhost:PORT/media` | URL publik awal file, tanpa `/` di akhir. Misalnya `https://img.domainkamu.com` (R2 + domain sendiri). Docker production mengisi default `https://API_DOMAIN/media` |
| `S3_ENDPOINT` | bila `s3` | – | R2: `https://<ACCOUNT_ID>.r2.cloudflarestorage.com` |
| `S3_REGION` | tidak | `auto` | R2 memakai `auto`. Penyedia lain: sesuai dokumentasinya |
| `S3_BUCKET` | bila `s3` | – | Nama bucket, misalnya `qrave-media` |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | bila `s3` | – | Buat token yang **dibatasi ke bucket ini saja** dengan izin baca & tulis object. Jangan di-commit |

Server menolak menyala bila `STORAGE_DRIVER=s3` tetapi salah satu variabel yang wajib kosong. Saat test, storage selalu `local` lalu di-mock di memori (`tests/setup/mocks.ts`).

### Invoice langganan

| Variabel | Wajib | Default | Keterangan |
|---|---|---|---|
| `INVOICE_ISSUER_NAME` | tidak | – | Nama penerbit di invoice (mis. nama PT). Kosong = bagian penerbit tidak ditampilkan |
| `INVOICE_ISSUER_ADDRESS` | tidak | – | Alamat penerbit |
| `INVOICE_ISSUER_TAX_ID` | tidak | – | NPWP penerbit |

Ketiganya boleh dibiarkan kosong (`INVOICE_ISSUER_NAME=`). Nilainya disalin ke invoice saat terbit, jadi mengubahnya tidak mengubah invoice lama. Lihat [22 · Invoice langganan](22-paket-langganan.md#invoice-langganan).

### Saldo, penarikan, dan job

| Variabel | Wajib | Default | Keterangan |
|---|---|---|---|
| `BALANCE_HOLD_DAYS` | tidak | `2` | Berapa hari dana pembayaran online ditahan (saldo pending) sebelum bisa ditarik. `0` = langsung cair, berguna saat uji lokal. Lihat [26-saldo-penarikan.md](26-saldo-penarikan.md) |
| `SETTLEMENT_INTERVAL_MINUTES` | tidak | `60` | Interval semua job berkala (settlement saldo + siklus langganan). `0` = job tidak jalan otomatis. Lihat [30-job-terjadwal.md](30-job-terjadwal.md) |
| `UNPAID_ORDER_EXPIRY_MINUTES` | tidak | `30` | Order QR yang menahan stok dan tidak dibayar dibatalkan otomatis setelah sekian menit tanpa aktivitas. `0` = tidak pernah. Lihat [37](37-stok.md#order-qr-yang-ditinggal) |
| `DATA_ENCRYPTION_KEY` | **ya** | | Kunci AES-256 (32 byte, base64) untuk mengenkripsi nomor rekening. Buat dengan `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. **Kalau hilang, semua nomor rekening tidak bisa dibaca lagi**: simpan di password manager, pakai kunci berbeda untuk development, test, dan production |
| `WITHDRAWAL_MIN_AMOUNT` | tidak | `50000` | Minimal penarikan dana (rupiah) |
| `WITHDRAWAL_FEE` | tidak | `0` | Biaya tetap per penarikan (rupiah), dibebankan ke outlet |

### Seed (hanya untuk `npm run db:seed`)

| Variabel | Wajib saat seed | Default | Keterangan |
|---|---|---|---|
| `SEED_SUPERADMIN_EMAIL` | ya | | Email super admin |
| `SEED_SUPERADMIN_PASSWORD` | ya | | Minimal 12 karakter. Sebaiknya juga ≤72 byte (batas bcrypt), karena seed tidak memeriksa batas ini |
| `SEED_SUPERADMIN_NAME` | tidak | `Super Admin` | Nama tampilan |

Variabel seed divalidasi terpisah di `prisma/seed.ts` dan tidak dibutuhkan saat server berjalan.

### Variabel opsional: kosongkan dengan menghapus barisnya

Variabel opsional seperti `DIRECT_URL` dan `GOOGLE_CLIENT_SECRET` memakai aturan `z.string().min(1).optional()`. Artinya, variabel itu boleh **tidak ada**, tapi **tidak boleh berupa string kosong**. Baris `GOOGLE_CLIENT_SECRET=` yang kosong akan **ditolak** dan server gagal start. Kalau tidak dipakai, hapus barisnya. Itu sebabnya kedua variabel ini tidak dicantumkan di `.env.example`.

### Catatan validasi

- **`SMTP_SECURE` sengaja tidak memakai `z.coerce.boolean()`.** Coerce boolean mengubah string apa pun yang tidak kosong menjadi `true`, termasuk string `"false"`. Karena itu dipakai `z.enum(["true", "false"])` lalu di-transform.
- **`PORT` dan `SMTP_PORT`** memakai `z.coerce.number()`, karena semua nilai dari `.env` berupa string.

### `TRUST_PROXY`

Express perlu tahu berapa banyak proxy yang berada di depan aplikasi, supaya `req.ip` berisi **IP user asli**, bukan IP proxy. Ini penting karena:

- **Rate limit** menghitung percobaan per IP. Kalau `req.ip` selalu berisi IP proxy, semua user di dunia berbagi satu kuota, dan satu orang bisa membuat semua orang terblokir.
- **Kolom `ip` di tabel `RefreshToken`** diisi dari `req.ip`.

| Lingkungan | Nilai |
|---|---|
| Lokal, tanpa proxy | `0` |
| Vercel | `1` (edge Vercel mengisi header `X-Forwarded-For`) |
| Di belakang satu reverse proxy (Nginx, load balancer) | `1` |
| Cloudflare + Nginx | `2` |

Jangan mengisi angka lebih besar dari jumlah proxy sebenarnya. Kalau terlalu besar, penyerang bisa memalsukan IP lewat header `X-Forwarded-For`.

### `.env.test`

Dipakai khusus oleh Jest. Isinya sama dengan `.env`, tetapi `DATABASE_URL` wajib mengarah ke database terpisah yang namanya mengandung kata `test`. Lihat [15-testing.md](15-testing.md#persiapan-pertama-kali).

Variabel yang ada di `.env` tetapi tidak ada di `.env.test` **tetap terbaca** saat test. Karena itu `.env.test` menetapkan sendiri `PAYMENT_GATEWAY=midtrans`, `BALANCE_HOLD_DAYS=2`, dan `REDIS_URL=` (kosong), supaya hasil test tidak berubah ketika `.env` development diubah (misalnya memakai `PAYMENT_GATEWAY=doku`).

---

## File konfigurasi

### `tsconfig.json`

Konfigurasi TypeScript utama untuk kode aplikasi (`src/`).

| Opsi | Nilai | Alasan |
|---|---|---|
| `rootDir` / `outDir` | `./src` / `./dist` | Hasil build di `dist/` dengan struktur yang sama dengan `src/` |
| `module` / `moduleResolution` | `nodenext` | Mengikuti cara Node.js me-resolve modul. Karena `package.json` bertipe `commonjs`, output-nya CommonJS |
| `target` | `es2022` | Fitur modern (top-level class fields, `Array.prototype.at`, dan seterusnya) |
| `types` | `["node"]` | Hanya tipe Node yang dimuat global |
| `strict` | `true` | Semua pengecekan ketat aktif |
| `noUncheckedIndexedAccess` | `true` | Akses `array[i]` bertipe `T \| undefined`. Itu sebabnya ada `!` di beberapa tempat (misalnya `split("@")[0]!`) |
| `isolatedModules` | `true` | Setiap file bisa dikompilasi sendiri (dibutuhkan oleh `tsx` dan `ts-jest`) |
| `esModuleInterop` | `true` | Memungkinkan `import express from "express"` |
| `skipLibCheck` | `true` | Tidak memeriksa file `.d.ts`. **Efek samping:** error di file deklarasi milik sendiri (misalnya `src/types/express.d.ts`) juga tidak terdeteksi, jadi periksa file itu secara manual saat mengubahnya |
| `sourceMap`, `declaration`, `declarationMap` | `true` | Stack trace menunjuk ke file `.ts` asli |

`exactOptionalPropertyTypes` **tidak** diaktifkan. Opsi ini membedakan "properti tidak ada" dari "properti bernilai `undefined`", sehingga banyak library (misalnya opsi `transport` di pino) menolak `undefined` eksplisit. Lihat [19-troubleshooting.md](19-troubleshooting.md#typescript).

### `tsconfig.build.json`

Dipakai oleh `npm run build`. Mewarisi `tsconfig.json` dan mengecualikan file test (`**/*.test.ts`, `**/*.spec.ts`).

### `tsconfig.test.json`

Dipakai oleh `ts-jest`. Mengubah `rootDir` menjadi `.` (karena test berada di `tests/`, di luar `src/`), menambahkan tipe global `jest`, dan meng-include `src` dan `tests`.

### `prisma.config.ts`

Konfigurasi Prisma 7. Sejak Prisma 7, URL database **tidak lagi** ditulis di `schema.prisma`, tetapi di file ini.

| Kunci | Nilai | Keterangan |
|---|---|---|
| `schema` | `prisma/schema.prisma` | Lokasi skema |
| `migrations.path` | `prisma/migrations` | Lokasi file migrasi |
| `migrations.seed` | `tsx prisma/seed.ts` | Dijalankan otomatis oleh `prisma migrate reset` |
| `datasource.url` | `env("DATABASE_URL")` | Dibaca dari `.env` (file ini meng-import `dotenv/config`) |

`env("DATABASE_URL")` melempar error jika variabel tidak ada. Itu sebabnya **semua** perintah Prisma CLI gagal jika `.env` belum dibuat.

### `vercel.json`

```json
{ "functions": { "src/app.ts": { "includeFiles": "src/emails/templates/**" } } }
```

Vercel hanya menyertakan file yang terdeteksi di-`import`. Template email dibaca lewat `fs.readFileSync`, sehingga tidak terdeteksi. `includeFiles` memaksanya ikut ter-deploy. Lihat [16-deployment.md](16-deployment.md#vercel).

> Qrave memakai Socket.IO dan job `setInterval`, yang keduanya butuh server yang terus berjalan. Di Vercel (serverless) keduanya tidak jalan. Lihat [16-deployment.md](16-deployment.md#vercel).

### `docker-compose.yaml`

Satu service `db` (PostgreSQL 17 Alpine) dengan healthcheck `pg_isready`. Port `5433` di host dipetakan ke `5432` di container, supaya tidak bentrok dengan PostgreSQL yang sudah terinstall di komputer.

### `jest.config.js`

Lihat [15-testing.md](15-testing.md#konfigurasi-jest).

### `scripts/copy-assets.js`

Menyalin `src/emails/templates/` ke `dist/emails/templates/` setelah `tsc`. Script ini dibutuhkan karena `tsc` hanya mengompilasi file `.ts`, sehingga file `.hbs` tidak ikut ke `dist/`.
