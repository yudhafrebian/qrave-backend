# 35 · Deploy ke VPS

Panduan dari VPS kosong sampai API Qrave berjalan di HTTPS. Acuan: **Ubuntu 22.04/24.04, 2 vCPU, 4 GB RAM**, satu server berisi semuanya. File-filenya ada di folder [`deploy/`](../deploy) dan [`Dockerfile`](../Dockerfile).

## Susunan

```
internet ──► Caddy (HTTPS otomatis, port 80/443)
               ├─► app1 (Node) ─┐
               └─► app2 (Node) ─┼─► db    PostgreSQL 17  (tidak dibuka ke internet)
                                └─► redis Redis 7        (tidak dibuka ke internet)
migrate: `prisma migrate deploy`, sekali jalan sebelum app menyala
```

| Keputusan | Alasan |
|---|---|
| **2 instance Node** | Load test tahap 1 menunjukkan satu proses Node mentok di satu core CPU ([34](34-load-test.md)). Satu instance per vCPU. |
| **Redis** | Wajib bila lebih dari satu instance: rate limit, realtime antar instance, dan kunci job dibagi lewat Redis ([16](16-deployment.md#banyak-instance-load-balancer)). Tidak perlu disimpan ke disk. |
| **Caddy** (bukan Nginx) | Sertifikat Let's Encrypt diambil dan diperpanjang otomatis tanpa certbot, WebSocket langsung jalan, dan ada cek kesehatan ke tiap instance. Konfigurasinya hanya [`deploy/Caddyfile`](../deploy/Caddyfile). |
| **PostgreSQL di VPS yang sama** | Paling sederhana dan murah untuk tahap awal. Bila nanti butuh, pindahkan ke managed database: cukup ganti `DATABASE_URL`. |
| **Docker Compose** | Semua komponen dan versinya tertulis di [`deploy/docker-compose.prod.yaml`](../deploy/docker-compose.prod.yaml); server bisa dibangun ulang dengan perintah yang sama. |

Pembagian RAM 4 GB: PostgreSQL ± 1,5 GB (`shared_buffers` 1 GB), dua instance Node masing-masing ± 200–400 MB, Redis maks 128 MB, sisanya untuk OS dan cache disk. Ditambah swap 2 GB sebagai cadangan.

Koneksi database: 2 instance × `DATABASE_POOL_SIZE` 20 = 40, di bawah `max_connections` 100. Sisanya untuk migrasi, backup, dan akses admin.

## Yang perlu disiapkan

1. **VPS Ubuntu** dengan akses SSH (sebaiknya login pakai SSH key, bukan password).
2. **Domain** untuk API, misalnya `api.domainkamu.com`. Buat **DNS A record** ke IP VPS **sebelum** stack dinyalakan, karena Caddy butuh domain itu sudah mengarah ke server untuk mengambil sertifikat.
3. Isi `.env` production: SMTP, Google Client ID, key payment gateway **production**, `DATA_ENCRYPTION_KEY` **baru khusus production**, dan email/password super admin pertama.
4. Akses repo dari VPS (deploy key GitHub, atau `git clone` lewat HTTPS dengan token).

## Langkah pertama kali

### 1. Persiapan server

```bash
ssh user@IP_VPS
git clone <url-repo> qrave && cd qrave/backend
sudo bash deploy/scripts/setup-server.sh
```

[`setup-server.sh`](../deploy/scripts/setup-server.sh) memasang Docker dan Compose dari repo resmi, mengatur zona waktu Asia/Jakarta, update keamanan otomatis, swap 2 GB, firewall UFW (hanya SSH, 80, 443), dan cron backup harian 02.00. Setelah selesai, **logout lalu login lagi** supaya user kamu bisa memakai `docker` tanpa `sudo`.

### 2. Isi konfigurasi

```bash
cp deploy/.env.example deploy/.env
chmod 600 deploy/.env
nano deploy/.env
```

Isi semua nilai. Nilai acak dibuat dengan `openssl rand -hex 32` (untuk `POSTGRES_PASSWORD` dan `JWT_SECRET`) dan `openssl rand -base64 32` (untuk `DATA_ENCRYPTION_KEY`). Variabel opsional yang tidak dipakai (misalnya `DOKU_*`) **dihapus atau dikomentari**, jangan dibiarkan kosong, karena nilai kosong ditolak saat start.

`DATABASE_URL`, `REDIS_URL`, `NODE_ENV`, `PORT`, dan `TRUST_PROXY` **tidak** diisi di `.env`. Nilainya ditetapkan di `docker-compose.prod.yaml`.

Simpan salinan `deploy/.env` (terutama `DATA_ENCRYPTION_KEY` dan `POSTGRES_PASSWORD`) di password manager.

### 3. Deploy

```bash
bash deploy/scripts/deploy.sh --no-pull
```

Build pertama memakan beberapa menit. Setelah selesai:

```bash
curl -s https://api.domainkamu.com/api/health
# {"ok":true,"db":"up","redis":"up"}
```

### 4. Super admin dan paket

```bash
cd deploy
docker compose -f docker-compose.prod.yaml run --rm migrate npm run db:seed
```

Seed membuat super admin dari `SEED_SUPERADMIN_*` dan mengisi paket Free/Basic/Pro. Aman dijalankan ulang. Setelah login pertama, ganti password super admin, lalu hapus `SEED_SUPERADMIN_PASSWORD` dari `deploy/.env`.

### 5. Webhook payment gateway

Daftarkan `https://api.domainkamu.com/api/v1/webhooks/midtrans` (atau `/doku`) di dashboard gateway, lalu uji dengan satu transaksi. Lihat [16 · URL webhook](16-deployment.md#url-webhook-payment-gateway).

## Update (deploy berikutnya)

```bash
cd ~/qrave/backend
bash deploy/scripts/deploy.sh
```

[`deploy.sh`](../deploy/scripts/deploy.sh) menjalankan:

1. `git pull`
2. build image baru
3. **backup database**
4. migrasi
5. mengganti `app1` lalu menunggu sampai sehat, jeda 5 detik, kemudian `app2`

Selama satu instance diganti, Caddy mengarahkan request ke instance yang lain, jadi **tidak ada downtime**. Bila instance baru tidak sehat dalam 2 menit, skrip berhenti dan menampilkan log. Instance yang belum diganti tetap melayani dengan versi lama.

Yang membuat penggantian mulus (sudah diuji, lihat [uji lokal](#uji-lokal-dengan-docker-desktop)):

- **Drain saat dihentikan.** Begitu menerima SIGTERM, instance menjawab `/api/health` dengan 503 tetapi tetap melayani selama `SHUTDOWN_DRAIN_MS` (5 detik), baru kemudian menutup server. Caddy sempat memindahkan trafik sebelum instance benar-benar mati.
- **Cek kesehatan Caddy** tiap 3 detik, ditambah cek pasif: instance yang gagal sekali dihindari 10 detik, dengan `dial_timeout` 1 detik. Tanpa ini, request ke container yang baru dihapus bisa menggantung beberapa detik menunggu DNS.
- **Jeda 5 detik** setelah `app1` sehat, supaya Caddy juga sudah melihatnya sehat sebelum `app2` dimatikan.

**Aturan migrasi tanpa downtime.** Migrasi dijalankan saat versi lama masih melayani request, jadi migrasi harus tetap cocok dengan kode lama:

| Perubahan | Cara aman |
|---|---|
| Tambah tabel / kolom opsional / index | Langsung, satu deploy |
| Tambah kolom wajib | Tambah sebagai opsional atau dengan default dulu, isi datanya, baru jadikan wajib di deploy berikutnya |
| Hapus / ganti nama kolom | Deploy 1: kode berhenti memakai kolom lama. Deploy 2: migrasi menghapusnya |

**Rollback kode.** `git checkout <commit-lama>` lalu `bash deploy/scripts/deploy.sh --no-pull`. Migrasi tidak ikut mundur. Bila migrasi yang bermasalah, pulihkan dari backup yang dibuat otomatis sebelum migrasi (lihat di bawah).

## Foto produk

Dua pilihan, diatur di `deploy/.env` (variabel lengkap di [02 · Konfigurasi](02-konfigurasi.md#foto-produk)):

| | Volume di VPS (default) | Cloudflare R2 (disarankan saat go-live) |
|---|---|---|
| Pengaturan | Tidak perlu apa-apa | `STORAGE_DRIVER=s3`, `S3_*`, `MEDIA_BASE_URL` |
| URL foto | `https://API_DOMAIN/media/...` | `https://img.domainkamu.com/...` |
| Yang melayani | app1/app2 (volume Docker `media`, dipakai bersama) | CDN Cloudflare, tidak membebani VPS |
| Backup | **Tidak** ikut `backup.sh` | Disimpan R2 |

Volume cocok untuk uji coba sebelum punya akun R2 dan domain. Untuk production, pakai R2: foto dilayani dari CDN dekat pengguna, bandwidth gratis, dan tidak hilang bila VPS rusak.

**Memasang R2:**

1. Di dashboard Cloudflare: aktifkan R2, lalu buat bucket, misalnya `qrave-media`.
2. Bucket → *Settings* → *Custom Domains*: hubungkan `img.domainkamu.com`. DNS domain harus sudah dikelola Cloudflare. Subdomain bawaan `r2.dev` dibatasi dan hanya untuk uji coba.
3. *Manage R2 API Tokens* → buat token dengan izin **Object Read & Write**, dibatasi ke bucket `qrave-media` saja. Catat Access Key ID, Secret Access Key, dan endpoint `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`.
4. Isi `STORAGE_DRIVER=s3`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, dan `MEDIA_BASE_URL=https://img.domainkamu.com` di `deploy/.env`, lalu `bash deploy/scripts/deploy.sh --no-pull`.

Foto yang sudah terunggah ke volume **tidak** pindah otomatis ke R2. Kalau sudah ada, salin isi volume ke bucket dengan struktur folder yang sama (misalnya pakai rclone) sebelum mengganti driver; key di database tetap sama.

Caddy menerima body sampai 6 MB khusus untuk path upload foto (`/api/v1/businesses/*/products/*/image`); request lain tetap maksimal 1 MB.

## Backup dan restore

- **Otomatis:** tiap hari 02.00 WIB dan sebelum setiap migrasi. Disimpan di `/var/backups/qrave/` selama 14 hari (`BACKUP_KEEP_DAYS`). Log di `/var/log/qrave-backup.log`.
- **Manual:** `bash deploy/scripts/backup.sh`
- **Restore:** `bash deploy/scripts/restore.sh /var/backups/qrave/qrave-YYYYMMDD-HHMMSS.dump`. Skrip mengecek file bisa dibaca, meminta konfirmasi, membuat backup kondisi sekarang dulu, menghentikan app, memulihkan data, lalu menyalakan app lagi.
- **Uji restore** sesekali di server lain atau di laptop. Backup yang belum pernah dicoba dipulihkan belum terbukti bisa dipakai.

### Salinan terenkripsi di luar VPS (Cloudflare R2)

Backup yang hanya ada di VPS ikut hilang bila VPS rusak atau terhapus, jadi kirim salinannya ke R2. Backup berisi data pribadi (nama, email, nomor rekening yang dienkripsi), sehingga salinan yang keluar dari VPS **selalu dienkripsi** dengan [age](https://age-encryption.org/) memakai pasangan kunci:

- **Public key** (`age1...`) disimpan di VPS. Hanya bisa mengenkripsi.
- **Private key** disimpan di password manager, **tidak** di VPS. Hanya ini yang bisa membuka backup. Jadi orang yang mendapat akses ke bucket R2, atau token R2 yang bocor, tetap tidak bisa membaca isinya.

`backup.sh` menolak mengirim backup kalau `RCLONE_REMOTE` diisi tetapi public key belum ada. Backup tidak pernah terkirim tanpa enkripsi.

**1. Buat pasangan kunci di laptop** (bukan di VPS). Pasang age (`winget install FiloSottile.age` di Windows, `brew install age` di macOS), lalu:

```bash
age-keygen -pq=false -o qrave-backup-key.txt
# Public key: age1xxxxxxxx...   ← dipakai di langkah 3
```

`-pq=false` wajib di age 1.4 ke atas. Tanpa itu, age membuat kunci *post-quantum* (`age1pq1...`, sangat panjang) yang tidak bisa dipakai oleh `age` versi Ubuntu (1.1) di VPS, sehingga enkripsi backup gagal. Kunci klasik (X25519) tetap sangat aman.

Simpan isi `qrave-backup-key.txt` di password manager (sebagai secure note), lalu hapus filenya dari laptop. **Kalau private key hilang, backup di R2 tidak bisa dibuka sama sekali.**

**2. Siapkan R2.** Buat bucket **terpisah** dari foto, misalnya `qrave-backup`, tanpa akses publik. Buat API token dengan izin **Object Read & Write** yang dibatasi ke bucket itu saja. Di VPS:

```bash
rclone config
# n (new remote) → nama: r2 → Storage: s3 → provider: Cloudflare
# access_key_id & secret_access_key: dari token R2
# endpoint: https://<ACCOUNT_ID>.r2.cloudflarestorage.com
# sisanya default
rclone lsd r2:            # harus menampilkan bucket qrave-backup
```

**3. Isi di `deploy/.env`:**

```bash
RCLONE_REMOTE=r2:qrave-backup
BACKUP_AGE_RECIPIENT=age1xxxxxxxx...
# BACKUP_REMOTE_KEEP_DAYS=30   (salinan di R2 lebih tua dihapus)
```

**4. Coba:** `bash deploy/scripts/backup.sh`, lalu `rclone ls r2:qrave-backup` harus menampilkan file `qrave-....dump.age`. Mulai saat itu, cron harian dan setiap deploy ikut mengirim salinan.

**Memulihkan dari R2** (misalnya di VPS baru):

```bash
rclone copy r2:qrave-backup/qrave-YYYYMMDD-HHMMSS.dump.age /var/backups/qrave/
nano ~/qrave-backup-key.txt        # tempel private key dari password manager
chmod 600 ~/qrave-backup-key.txt
AGE_IDENTITY=~/qrave-backup-key.txt bash deploy/scripts/restore.sh /var/backups/qrave/qrave-YYYYMMDD-HHMMSS.dump.age
rm ~/qrave-backup-key.txt          # jangan tinggalkan private key di VPS
```

Hasil dekripsi hanya ditulis ke file sementara yang langsung dihapus setelah restore.

Token di VPS bisa menghapus isi bucket. Kalau ingin perlindungan terhadap penyerang yang menguasai VPS, aktifkan **Bucket Lock** di bucket `qrave-backup` (Settings R2) supaya file tidak bisa dihapus sebelum umur tertentu, misalnya 30 hari.

## Uji lokal dengan Docker Desktop

Stack yang sama bisa dicoba di laptop sebelum ke VPS. Buat `deploy/.env` dengan `API_DOMAIN=localhost` (Caddy memakai sertifikat lokal, jadi `curl -k`), nilai rahasia acak, dan nilai dummy untuk SMTP/Google/gateway. Lalu `bash deploy/scripts/deploy.sh --no-pull` dari Git Bash.

Hasil uji 2026-12-09 (Windows 11, Docker Desktop):

| Yang diuji | Hasil |
|---|---|
| Build image + start 5 service | Semua `healthy`, `/api/health` → `{"ok":true,"db":"up","redis":"up"}`, HTTP dialihkan ke HTTPS |
| Alur ujung-ke-ujung lewat Caddy | Login, buat business/outlet/produk/meja, buka shift, order QR, bayar tunai: lancar |
| Realtime antar instance | Socket kasir menempel di satu instance, request disebar ke dua instance: 10 dari 10 event `menu:sold-out` diterima (lewat Redis adapter) |
| Pembagian beban | Trafik masuk ke app1 dan app2 |
| Penggantian app1 → app2 sambil request terus dikirim | 0 request gagal, tanpa jeda lambat (setelah drain + penyetelan Caddy di atas) |
| Backup lalu restore | Data kembali ke kondisi backup, app sehat lagi, alur ujung-ke-ujung tetap jalan |

Catatan khusus Windows (tidak terjadi di VPS Linux):

- `backup.sh` menulis ke `/var/backups/qrave`, yang tidak ada di Windows. Jalankan dengan `BACKUP_DIR=<folder lain>`.
- Git Bash mengubah path seperti `/etc/caddy/Caddyfile` di argumen `docker compose exec` menjadi path Windows, sehingga `caddy reload` di akhir `deploy.sh` gagal diam-diam. Untuk perintah manual, awali dengan `MSYS_NO_PATHCONV=1`. Jangan pakai variabel itu saat menjalankan `deploy.sh` sendiri, karena path skripnya ikut rusak.
- Saat image dibuild, CPU penuh dan port-forwarding Docker Desktop sesekali macet beberapa detik. Request itu tidak pernah sampai ke Caddy, jadi bukan masalah aplikasi.

**Prisma Client di Docker.** Generator di `prisma/schema.prisma` menetapkan `moduleFormat = "cjs"` dan `importFileExtension = "js"` secara eksplisit. Tanpa itu, `prisma generate` di dalam build Docker menebak format yang salah (ESM dengan import `.ts`), dan container gagal start dengan `Cannot use import.meta outside a module` atau `Cannot find module './internal/class.ts'`.

## Operasional sehari-hari

Jalankan dari folder `deploy/`. Supaya pendek, buat alias:

```bash
alias dc='docker compose -f ~/qrave/backend/deploy/docker-compose.prod.yaml --project-directory ~/qrave/backend/deploy'
```

| Kebutuhan | Perintah |
|---|---|
| Status semua service | `dc ps` |
| Log API (ikuti) | `dc logs -f --tail 100 app1 app2` |
| Log HTTPS / akses | `dc logs -f caddy` |
| Kueri lambat (> 500 ms) | `dc logs db \| grep duration` |
| Restart satu instance | `dc restart app1` |
| Masuk ke database | `dc exec db psql -U qrave -d qrave` |
| Pemakaian CPU/RAM per container | `docker stats` |
| Sisa disk | `df -h` dan `docker system df` |

Log tiap container dibatasi 5 file × 20 MB, jadi disk tidak penuh oleh log. Log aplikasi berformat JSON (pino).

Semua container memakai `restart: unless-stopped` dan Docker aktif saat boot, jadi setelah VPS reboot semuanya menyala sendiri.

## Keamanan

- Hanya port 22, 80, dan 443 yang terbuka. PostgreSQL dan Redis **tidak** di-publish ke host. Catatan: port yang di-publish Docker melewati aturan UFW, jadi jangan menambahkan `ports:` ke `db` atau `redis`.
- `deploy/.env` ber-permission `600` dan tidak di-commit.
- Container API berjalan sebagai user `node` (bukan root), tanpa devDependencies dan tanpa source TypeScript.
- Sertifikat HTTPS diperpanjang otomatis oleh Caddy.
- Disarankan: matikan login SSH dengan password (`PasswordAuthentication no`) dan login root langsung (`PermitRootLogin no`) di `/etc/ssh/sshd_config`.
- Bila memakai Cloudflare proxy (awan oranye) di depan VPS, set Caddy `trusted_proxies` ke rentang IP Cloudflare dan `TRUST_PROXY` ke `2`. Tanpa itu rate limit dan sticky session realtime melihat IP Cloudflare, bukan IP pelanggan.

## Menaikkan kapasitas

Urutan yang disarankan:

1. **VPS lebih besar** (4 vCPU / 8 GB): tambah `app3`, `app4` di compose dan Caddyfile, naikkan `shared_buffers` dan `effective_cache_size` PostgreSQL. Total pool tetap di bawah `max_connections`.
2. **Pisahkan database** ke managed PostgreSQL atau VPS sendiri: ganti `DATABASE_URL`, hapus service `db`.
3. **Beberapa VPS aplikasi** di belakang load balancer, dengan Redis dan PostgreSQL terpisah.

Sebelum dan sesudah menaikkan kapasitas, ukur dengan load test tahap 2 ([34](34-load-test.md#rekomendasi-untuk-tahap-2-vps)): jalankan k6 dari komputer lain ke VPS.

## Checklist go-live

Lengkapi juga [16 · Checklist go-live](16-deployment.md#checklist-go-live).

- [ ] DNS A record `API_DOMAIN` → IP VPS
- [ ] `deploy/.env` lengkap, permission `600`, salinannya di password manager
- [ ] `https://API_DOMAIN/api/health` → `{"ok":true,"db":"up","redis":"up"}`
- [ ] `dc ps`: app1 dan app2 `healthy`, migrate `exited (0)`
- [ ] Seed dijalankan, password super admin diganti, `SEED_SUPERADMIN_PASSWORD` dihapus dari `.env`
- [ ] Webhook gateway terdaftar dan diuji dengan satu transaksi
- [ ] Backup manual berhasil, file ada di `/var/backups/qrave/`
- [ ] Salinan backup terenkripsi ke R2 aktif (`rclone ls r2:qrave-backup` menampilkan `.dump.age`), private key age tersimpan di password manager
- [ ] Restore pernah diuji
- [ ] Realtime layar dapur tersambung lewat `wss://API_DOMAIN`
- [ ] Foto produk memakai R2 + domain sendiri (`MEDIA_BASE_URL`), upload dan tampil di menu sudah dicoba
- [ ] Load test tahap 2 dijalankan dari komputer lain
