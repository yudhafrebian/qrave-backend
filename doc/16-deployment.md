# 16 · Deployment

## Build

```bash
npm run build
```

1. `tsc -p tsconfig.build.json` mengompilasi `src/` ke `dist/` (file test dikecualikan).
2. `node scripts/copy-assets.js` menyalin `src/emails/templates/` ke `dist/emails/templates/`. `tsc` hanya mengompilasi `.ts`, sehingga file `.hbs` tidak ikut tanpa langkah ini.

Menjalankan hasil build:

```bash
npm start   # node dist/server.js
```

Kalau ada template email yang hilang di `dist/`, server langsung gagal start dengan error `ENOENT`. Ini disengaja, supaya masalahnya ketahuan saat deploy, bukan saat user mendaftar.

## Server biasa (VPS, Docker, Railway, Render, Fly.io)

Langkah umum:

```bash
npm ci
npm run build
npm run db:deploy      # terapkan migrasi
npm start
```

- `npm ci` juga menjalankan `prisma generate` (lewat `postinstall`).
- `db:deploy` (`prisma migrate deploy`) aman dijalankan setiap deploy. Perintah ini hanya menerapkan migrasi yang belum diterapkan, dan tidak pernah mereset data.
- Proses menangani `SIGTERM`: berhenti menerima koneksi baru, menyelesaikan request yang sedang berjalan, menutup koneksi database, lalu keluar (paksa keluar setelah 10 detik). Ini cocok dengan cara platform container menghentikan aplikasi.
- Health check untuk platform: `GET /api/health` (200 jika database terhubung, dan Redis bila `REDIS_URL` diisi; selain itu 503). Selama fase drain saat dimatikan (`SHUTDOWN_DRAIN_MS`), health juga 503 agar load balancer memindahkan trafik lebih dulu.

### Docker dan VPS

[`Dockerfile`](../Dockerfile) di root repo punya dua target: `runtime` (server API: hanya dependency production dan `dist/`, berjalan sebagai user `node`, dengan health check) dan `tools` (Prisma CLI untuk migrasi dan seed). Migrasi sengaja dipisah dari server supaya dijalankan **sekali per deploy**, bukan oleh setiap instance.

Stack production lengkap untuk satu VPS (2 instance, PostgreSQL, Redis, Caddy HTTPS), skrip deploy tanpa downtime, serta backup dan restore ada di [35 · Deploy ke VPS](35-deploy-vps.md).

`bcryptjs` dipilih (bukan `bcrypt` native) supaya image Alpine tidak butuh alat kompilasi native. Hash dan compare-nya dijalankan di worker thread supaya tidak memblokir request lain (lihat [34](34-load-test.md)).

## Vercel

> **Qrave sebaiknya tidak di-deploy ke Vercel.** Socket.IO (layar dapur & kasir, [29](29-realtime.md)) dan job berkala (settlement saldo & siklus langganan, [30](30-job-terjadwal.md)) dijalankan oleh `src/server.ts` dan butuh proses yang terus hidup. Di Vercel, `server.ts` tidak dipakai, sehingga realtime tidak jalan dan job tidak pernah berjalan (saldo tidak pernah cair, langganan tidak pernah turun ke Free). Pakai server biasa (VPS, Docker, Railway, Render, Fly.io). Kalau tetap memakai serverless, job harus dipicu dari luar (cron yang memanggil `POST /admin/balances/settle` dan `POST /admin/subscriptions/run-jobs` sebagai super admin) dan realtime harus diganti layanan terpisah.

`src/app.ts` meng-export `app` sebagai **default export**. Vercel mengenalinya otomatis dan menjalankannya sebagai serverless function. `src/server.ts` (yang memanggil `app.listen`) tidak dipakai di Vercel.

Yang perlu diperhatikan:

| Hal | Penjelasan |
|---|---|
| Template email | Vercel mengompilasi `src/app.ts` sendiri (tidak memakai `dist/`) dan hanya menyertakan file yang di-`import`. Template dibaca lewat `fs`, jadi `vercel.json` memaksanya ikut dengan `includeFiles: "src/emails/templates/**"` |
| `TRUST_PROXY` | Isi `1` |
| Migrasi | Jalankan `prisma migrate deploy` di build command atau dari pipeline CI, bukan saat runtime |
| Email | Sudah dikirim dengan `await` sebelum respons, karena pekerjaan setelah respons bisa dihentikan di serverless |
| Rate limit | Default di memori per instance. Instance serverless bisa banyak dan berumur pendek, sehingga limit kurang efektif. Isi `REDIS_URL` (mis. Upstash) supaya hitungan dibagi |
| Koneksi database | Serverless membuka banyak koneksi. Pakai connection pooler (Neon, Supabase pooler, PgBouncer) |
| `SIGTERM` handler | Tidak berlaku di serverless (hanya di `server.ts`) |

## Banyak instance (load balancer)

Satu instance sudah cukup untuk tahap awal. Kode sudah disiapkan untuk lebih dari satu instance, tapi **mati secara default**: baru aktif bila `REDIS_URL` diisi. Load balancer-nya sendiri (Nginx, Caddy, load balancer cloud, atau fitur platform) diatur di infrastruktur, bukan di kode. Stack VPS di [35](35-deploy-vps.md) sudah memakai 2 instance + Redis + Caddy.

| Bagian | Satu instance (tanpa `REDIS_URL`) | Banyak instance (`REDIS_URL` diisi) |
|---|---|---|
| Rate limit | Hitungan di memori proses | Hitungan di Redis, dibagi semua instance |
| Realtime (Socket.IO) | Event hanya ke klien di proses yang sama | `@socket.io/redis-adapter`: event dari instance mana pun sampai ke semua klien di room |
| Job terjadwal | Jalan tiap tick | Tiap tick hanya instance yang mendapat kunci `lock:jobs:tick` yang menjalankan; yang lain melewatkan. `RUN_JOBS=false` mematikan job di instance tertentu |
| Health check | `redis: "disabled"` | `PING` Redis; Redis putus → 503 supaya instance dikeluarkan dari pool |

Yang wajib di sisi load balancer:

- **Sticky session** (afinitas berdasarkan cookie atau IP) untuk path `/socket.io/`. Socket.IO memulai koneksi lewat HTTP long-polling, dan beberapa request awal itu harus sampai ke instance yang sama. Tanpa sticky session muncul error `Session ID unknown`.
- **Dukungan WebSocket** (header `Upgrade`/`Connection` diteruskan), dan timeout idle yang cukup panjang (mis. 60 detik atau lebih).
- `TRUST_PROXY` diisi sesuai jumlah proxy di depan aplikasi, supaya rate limit memakai IP pelanggan asli.
- Health check ke `GET /api/health`.

Hal lain yang perlu diperhatikan:

- **Koneksi database** dikali jumlah instance. Pastikan total pool tidak melebihi batas PostgreSQL, atau pakai PgBouncer.
- **Migrasi** dijalankan sekali per deploy (pipeline atau satu instance), bukan oleh setiap instance.
- Redis untuk Qrave hanya menyimpan hitungan rate limit, kunci job, dan pesan pub/sub, jadi tidak perlu persistensi atau backup.
- Mencoba lokal: `docker compose --profile scale up -d` menjalankan Redis di port 6379, lalu isi `REDIS_URL=redis://localhost:6379` dan jalankan dua proses dengan `PORT` berbeda.

## Environment production

| Variabel | Nilai production |
|---|---|
| `NODE_ENV` | `production`. **Wajib**, karena mengaktifkan cookie `secure` dan log JSON |
| `WEB_ORIGIN` | `https://app.domainkamu.com` |
| `JWT_SECRET` | Acak, unik, minimal 32 karakter. Berbeda dengan development |
| `TRUST_PROXY` | Sesuai infrastruktur |
| `DATABASE_URL` | Database production (dengan pooler kalau serverless) |
| `SMTP_*`, `MAIL_FROM` | Penyedia email dengan domain terautentikasi |
| `GOOGLE_CLIENT_ID` | OAuth Client dengan origin production |
| `PAYMENT_GATEWAY` | Gateway untuk checkout baru (`midtrans` / `doku`) |
| `MIDTRANS_SERVER_KEY`, `MIDTRANS_IS_PRODUCTION=true` | Server key **production** (bukan `SB-...`) |
| `DOKU_CLIENT_ID`, `DOKU_SECRET_KEY`, `DOKU_IS_PRODUCTION=true` | Kredensial DOKU production, bila memakai DOKU |
| `DATA_ENCRYPTION_KEY` | Kunci **khusus production**, disimpan di password manager. Kalau hilang, nomor rekening tidak bisa dibaca lagi |
| `BALANCE_HOLD_DAYS` | Masa tahan dana sesuai jadwal settlement gateway (default 2). **Jangan `0` di production** |
| `SETTLEMENT_INTERVAL_MINUTES` | Interval job (default 60). Jangan `0` kecuali job dipicu dari luar |
| `WITHDRAWAL_MIN_AMOUNT`, `WITHDRAWAL_FEE` | Kebijakan penarikan dana |

## URL webhook payment gateway

Daftarkan URL berikut di dashboard gateway (harus HTTPS dan bisa diakses publik):

| Gateway | Menu | URL |
|---|---|---|
| Midtrans | Settings → Payment → Notification URL | `https://api.domainkamu.com/api/v1/webhooks/midtrans` |
| DOKU | Back Office, pengaturan Notification URL | `https://api.domainkamu.com/api/v1/webhooks/doku` |

Signature DOKU dihitung dari **path** URL notifikasi. Kalau proxy mengubah path (misalnya memotong prefix), signature tidak cocok dan webhook ditolak `401`. Lihat [25-pembayaran-gateway.md](25-pembayaran-gateway.md).

Untuk uji lokal, pakai tunnel (misalnya `ngrok http 4000`) lalu daftarkan URL tunnel-nya. Tanpa webhook pun status pembayaran tetap tersinkron saat frontend memanggil endpoint status pembayaran.

## Frontend dan backend di domain berbeda

Cookie memakai `sameSite: "lax"`. Browser mengirim cookie `lax` hanya ke situs yang **sama** (*same-site*: domain utama yang sama, misalnya `example.com`).

| Frontend | Backend | Cookie terkirim? |
|---|---|---|
| `app.example.com` | `api.example.com` | ✅ Ya (*same-site*) |
| `example.com` | `example.com/api` | ✅ Ya |
| `app.vercel.app` | `api.onrender.com` | ❌ Tidak (*cross-site*) |

Untuk skenario *cross-site*, pilihan terbaiknya adalah memakai subdomain dari domain yang sama. Alternatifnya, ubah cookie menjadi `sameSite: "none"` (wajib bersama `secure: true`) di `src/lib/token.ts`. Tapi ini mengurangi perlindungan CSRF, dan beberapa browser memblokir cookie pihak ketiga.

## Mengubah prefix API

Kalau API dipasang di path lain (misalnya `/backend/api/v1`), ubah juga `path` cookie refresh di `src/lib/token.ts` (`refreshCookieOptions`). Kalau tidak, browser tidak mengirim cookie refresh ke endpoint refresh.

## Checklist go-live

- [ ] `NODE_ENV=production`
- [ ] HTTPS aktif di frontend dan backend
- [ ] Semua env production terisi (lihat tabel di atas)
- [ ] `npm run db:deploy` berhasil
- [ ] `npm run db:seed` untuk super admin pertama, lalu ganti password admin
- [ ] `GET /api/health` → `{"ok":true,"db":"up"}`
- [ ] Log saat start menampilkan `SMTP ready`
- [ ] Uji alur register → email masuk → verifikasi → login di production
- [ ] SPF, DKIM, DMARC = PASS (Gmail → Show original)
- [ ] Google OAuth: origin production terdaftar, consent screen sudah *published*
- [ ] Pembersihan token lama dijadwalkan ([13-database.md](13-database.md#pembersihan-data))
- [ ] Checklist keamanan di [14-keamanan.md](14-keamanan.md#checklist-keamanan-sebelum-production)
- [ ] Server berjalan sebagai proses yang terus hidup (bukan serverless), supaya realtime dan job berkala jalan
- [ ] Log saat start **tidak** menampilkan `jobs: job otomatis dimatikan`
- [ ] Key payment gateway production terisi; URL webhook terdaftar dan sudah diuji dengan satu transaksi
- [ ] `DATA_ENCRYPTION_KEY` production tersimpan aman di luar server
- [ ] `npm run db:seed` juga mengisi paket Free/Basic/Pro

## CI (GitHub Actions)

Workflow ada di `.github/workflows/ci.yml` dan berjalan otomatis setiap kali:

- **push ke branch `main`**, dan
- **pull request** dibuat atau diperbarui (ke branch mana pun).

Kalau ada push baru ke branch yang sama saat CI masih berjalan, run lama dibatalkan (`concurrency`), sehingga yang diuji selalu commit terbaru dan kuota menit tidak terbuang. Workflow hanya punya izin baca (`permissions: contents: read`).

Ada dua job yang berjalan paralel: **Typecheck, test & build** dan **Docker image**.

### Langkah job "Typecheck, test & build"

| # | Langkah | Gunanya |
|---|---|---|
| 1 | Checkout | Mengambil kode |
| 2 | Setup Node.js 22 (dengan cache npm) | Node 22 adalah LTS dan memenuhi syarat Prisma 7 |
| 3 | `npm ci` | Instalasi bersih **persis** sesuai `package-lock.json`. Gagal kalau lockfile tidak sinkron dengan `package.json`. Juga menjalankan `prisma generate` |
| 4 | Buat `.env.test` | File ini di-`.gitignore`, jadi dibuat di dalam workflow |
| 5 | `npm run typecheck` | Cek tipe kode aplikasi |
| 6 | `tsc -p tsconfig.test.json` | Cek tipe file test |
| 7 | `npm test` | Semua test dengan PostgreSQL sungguhan |
| 8 | `npm run build` | Memastikan build berhasil |
| 9 | Cek `dist/emails/templates` | Memastikan template email ikut tersalin ke hasil build |

### Langkah job "Docker image"

Menguji image production dari [`Dockerfile`](../Dockerfile), yang dipakai di VPS ([35](35-deploy-vps.md)). Masalah di image Alpine tidak terlihat di job test biasa, misalnya format modul Prisma Client, binary native `sharp`, atau file yang tidak ikut ter-copy.

| # | Langkah | Gunanya |
|---|---|---|
| 1 | Build target `runtime` dan `tools` (Buildx, cache GitHub Actions) | Build kedua dan seterusnya jauh lebih cepat karena layer yang tidak berubah diambil dari cache |
| 2 | [`scripts/docker-smoke.js`](../scripts/docker-smoke.js) di dalam container | Memuat seluruh aplikasi dan memproses satu gambar dengan `sharp` |
| 3 | Image `tools` menjalankan `prisma migrate deploy` ke PostgreSQL kosong | Semua migrasi bisa dijalankan dari image production |
| 4 | Server dinyalakan (`NODE_ENV=production`), lalu `/api/health` dicek sampai 60 detik | Server benar-benar bisa start dan terhubung ke database |

Env di job ini nilai tiruan. Kalau langkah 4 gagal, log container ditampilkan.

### Database di CI

PostgreSQL 17 dijalankan sebagai *service container* dengan database `starter_db_test` (user dan password `postgres`). Langkah-langkah job baru dimulai setelah healthcheck `pg_isready` lulus. Nama database mengandung `test`, sehingga lolos pengaman di `tests/setup/global-setup.ts`. Container ini dibuat baru di setiap run dan dibuang setelahnya.

### Kenapa `DATABASE_URL` diset di level job

`npm ci` menjalankan `postinstall` → `prisma generate`, dan `prisma.config.ts` memanggil `env("DATABASE_URL")`, yang gagal kalau variabel itu tidak ada. Langkah ini berjalan **sebelum** `.env.test` dibuat, jadi `DATABASE_URL` harus sudah tersedia sebagai env job.

### Secret

**Tidak ada secret yang dibutuhkan.** Email dan Google di-mock di test, sehingga `SMTP_*`, `GOOGLE_CLIENT_ID`, dan `JWT_SECRET` di `.env.test` CI hanya nilai tiruan. Jangan pernah menaruh kredensial asli di file workflow.

### Melihat hasil

Buka tab **Actions** di repo GitHub. Setiap commit dan pull request mendapat tanda ✅ atau ❌. Klik run yang gagal untuk melihat log langkah yang bermasalah.

Untuk mencegah merge saat CI gagal: **Settings → Rules → Rulesets → New branch ruleset** untuk `main`, lalu aktifkan **Require status checks to pass** dan pilih check **Typecheck, test & build** dan **Docker image**.

### Kuota

Repo publik tidak dibatasi. Repo privat mendapat kuota gratis 2.000 menit per bulan, dan satu run project ini kira-kira memakan 3–6 menit (dua job paralel; job Docker lebih cepat setelah cache terisi).

### Menyesuaikan

| Kebutuhan | Ubah di `ci.yml` |
|---|---|
| Branch utama bukan `main` | `on.push.branches` |
| Menguji beberapa versi Node | Tambahkan `strategy.matrix.node: [20, 22, 24]` lalu ganti `node-version: 22` dengan `node-version: ${{ matrix.node }}` |
| Menambah variabel env yang wajib di `env.ts` | Tambahkan ke langkah **Create .env.test**. Kalau lupa, test gagal dengan `process.exit called with "1"` |
| Menambah langkah deploy | Buat job baru dengan `needs: test`, sehingga deploy hanya berjalan kalau test lulus |
