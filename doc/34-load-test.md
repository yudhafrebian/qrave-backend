# 34 · Load Test

Load test tahap 1 dijalankan **di laptop** (Windows, 12 thread, RAM 7 GB; server, PostgreSQL 17, dan k6 di mesin yang sama). Tujuannya mencari **masalah di kode**: kueri lambat, index yang kurang, antrean lock, dan error yang hanya muncul saat ramai. Angka request per detik di sini **bukan** patokan kapasitas production. Itu tugas tahap 2 di VPS, dengan k6 dijalankan dari mesin lain.

Cara menjalankan ada di [`loadtest/README.md`](../loadtest/README.md).

## Skenario "jam ramai"

Data uji: 20 usaha (paket Pro) × 2 outlet. Setiap outlet punya 20 meja, 30 produk (dengan varian dan modifier), pajak 10% dan service 5%, serta tiga staf (manager, kasir, dapur). Riwayat 60 hari × 150 order lunas per outlet (**360.000 order**) membuat laporan diuji terhadap tabel yang besar.

| Skenario | Yang dilakukan | Beban (profil `peak`) |
|---|---|---|
| `customers` | Scan QR → menu → pesan → 60% bayar online (gateway tiruan + webhook), 40% bayar tunai di kasir → cek status | naik ke 15 pelanggan/detik |
| `cashiers` | Order takeaway + bayar tunai, kadang buka daftar order | naik ke 5/detik |
| `kitchen` | Layar dapur polling tiket tiap ± 3 detik, memajukan status, menyelesaikan order | 1 layar per outlet |
| `reports` | Laporan 30 hari: ringkasan, harian, produk, jam, kategori, perbandingan outlet | 2/detik |
| `hotspot` | 20 kasir sekaligus di **satu** outlet (antrean nomor order & pembayaran) | menit ke-4–6 |
| `logins` | Staf login bersamaan (ganti shift) | 3/detik, menit ke-5–6 |
| `realtime` | WebSocket layar dapur + kasir tiap outlet tetap terbuka | 80 koneksi |

Durasi 8 menit: pemanasan (1/3 beban), naik ke puncak, puncak 3 menit, turun.

Target (p95): baca < 300 ms, tulis < 500 ms, laporan < 1 detik, error < 1%.

## Temuan dan perbaikan

### 1. Hasil build production tidak bisa jalan (kritis)

`src/routes.ts` mengimpor tiga router lewat `../src/modules/...`. Dengan `tsx` (mode dev) path itu kebetulan benar, tapi di `dist/` path itu menunjuk ke file `.ts` mentah sehingga `npm start` langsung crash (`Cannot find module`). **Diperbaiki:** import menjadi `./modules/...`. Ini ketahuan karena load test menjalankan hasil build, bukan `tsx`.

### 2. Daftar order kasir menghitung seluruh tabel `OrderItem` (skala)

`GET /outlets/:id/orders` memakai `_count: { items }` di Prisma. Untuk daftar dengan `ORDER BY ... LIMIT`, Prisma menerjemahkannya menjadi `COUNT(*) ... GROUP BY orderId` atas **seluruh** `OrderItem` milik **semua usaha**, baru kemudian difilter. Hasilnya 243 ms untuk 20 baris walau tanpa beban, dan makin lambat seiring data platform bertambah.

**Diperbaiki:** jumlah item dihitung terpisah (`groupBy` hanya untuk id order di halaman itu). Bentuk respons tetap sama. Ditambah index `Order(outletId, createdAt)` (migrasi `20261208100000_order_outlet_created_index`) supaya daftar tanpa filter status tidak perlu mengurutkan semua order outlet.

`_count` lain di kode (`findFirst` per id, katalog) diperiksa: dengan filter `id = ...` Postgres bisa menyaring lebih dulu, jadi tetap 1–2 ms.

### 3. Tiket dapur `READY` menumpuk, tiket baru tidak terlihat (bug fungsional)

Daftar tiket aktif memuat semua tiket `READY` selamanya, termasuk yang ordernya sudah disajikan atau selesai. Karena daftar dibatasi 200 tiket dan diurutkan dari yang terlama, **setelah ± 200 tiket dalam sehari tiket baru tidak muncul di layar dapur**. Polling juga makin berat (sampai 312 KB per panggilan).

**Diperbaiki:** tiket `READY` hanya tampil selama ordernya belum `SERVED`/`COMPLETED`/`CANCELLED`. Saat order diubah ke `SERVED`/`COMPLETED`, tiket `READY`-nya ditandai berubah dan dikirim ulang lewat `kitchen:ticket`, supaya layar dapur (polling atau realtime) bisa menghapusnya. Lihat [24](24-order-kasir-dapur.md) dan [29](29-realtime.md).

### 4. Login memblokir seluruh API (bcrypt di thread utama)

`bcryptjs` adalah JavaScript murni. Satu login (cost 12) memakan **± 240 ms CPU di thread utama**, dan selama itu semua request lain menunggu. Tiga login per detik membuat event loop terlambat 300–400 ms dan median login 4,6–7 detik. Ini juga celah DoS lewat endpoint login.

**Diperbaiki:** hash dan compare dijalankan di **worker thread** (maksimal 2) di `src/lib/hash-password.ts`. Cost tetap 12, format hash sama (hash lama tetap valid), thread utama tetap responsif. Saat test (cost 4) tetap di thread utama. Diukur ulang dengan 3 login/detik di tengah beban puncak: event loop p99 tetap **15–20 ms** (sebelumnya 300–400 ms), dan CPU proses naik di atas 100% karena bcrypt kini memakai core lain.

### 5. Pool koneksi database 10 dan tidak bisa diatur

Driver `pg` memakai default 10 koneksi. Saat puncak, ke-10 koneksi penuh dengan 200–330 request mengantre, lalu muncul error `Unable to start a transaction in the given time` (menunggu koneksi lebih dari 2 detik).

**Diperbaiki:** pool dibuat sendiri dan ukurannya diatur lewat `DATABASE_POOL_SIZE` (default tetap 10). Catatan: menaikkan pool ke 30 **tidak** membuat lebih cepat di laptop ini, karena hambatan utamanya CPU Node (lihat di bawah). Di VPS, atur pool sesuai jumlah instance (lihat [Rekomendasi](#rekomendasi-untuk-tahap-2-vps)).

### Yang diperiksa dan tidak bermasalah

- Kueri laporan (30 hari, 4.500 order per outlet): 20–60 ms. Index `Payment(outletId, status, paidAt)` terpakai.
- Pembayaran mengunci shift kasir dengan `FOR SHARE`, jadi pembayaran paralel tidak saling menunggu.
- Middleware auth dan akses outlet: satu kueri ringan per request.
- Realtime: 80 koneksi WebSocket stabil, tidak ada join yang gagal, event tiket sampai.
- Tidak ada deadlock. Order dan pembayaran yang dibuat sama dengan yang lunas.

## Hasil

Perbandingan pada kondisi yang sama (pool 10, tanpa hotspot dan login, data baru):

| Endpoint (median / p95) | Sebelum | Sesudah |
|---|---|---|
| Menu QR | 1.411 / 2.549 ms | **257 / 1.489 ms** |
| Order QR | 1.027 / 1.811 ms | **243 / 1.087 ms** |
| Order kasir | 1.518 / 2.796 ms | **337 / 1.629 ms** |
| Daftar order | 1.215 / 1.875 ms | **146 / 892 ms** |
| Bayar tunai | 943 / 2.304 ms | **227 / 1.317 ms** |
| Laporan ringkasan | 234 / 1.499 ms | **153 / 932 ms** |
| Error | 0% | 0,01% |
| Throughput | 92 req/detik | 91 req/detik |

Pada beban yang sama, median menjadi ± 4 kali lebih cepat. Tapi di fase puncak CPU proses Node mencapai 85–98% satu core, sehingga p95 masih di atas target. **Di laptop ini, satu proses Node mentok di ± 90–110 req/detik.** Pada profil `burst` (3 menit langsung puncak), hampir semua endpoint lolos target.

Sebagai gambaran, beban puncak tes ini (15 order QR + 5 order kasir per detik, ± 72.000 order per jam) jauh di atas kebutuhan 40 outlet sungguhan.

## Rekomendasi untuk tahap 2 (VPS)

1. **Jalankan beberapa instance Node** (satu per core, misalnya lewat PM2 cluster atau beberapa container) di belakang Nginx, dengan `REDIS_URL` diisi. Kode sudah siap (lihat [16 · Banyak instance](16-deployment.md#banyak-instance-load-balancer)). Hambatan utama di tahap 1 adalah CPU satu proses Node.
2. **Ukuran pool:** `DATABASE_POOL_SIZE` × jumlah instance harus di bawah `max_connections` PostgreSQL (default 100). Contoh: 4 instance × 15 = 60.
3. **Layar dapur pakai realtime**, polling `updatedSince` hanya sebagai cadangan dengan interval panjang (misalnya 30 detik). Polling 3 detik dari ratusan outlet akan jadi beban terbesar.
4. **Ulangi load test dari mesin lain** ke VPS staging, dengan pool dan jumlah instance seperti production.
5. **Pantau:** waktu respons p95, CPU per instance, koneksi database, dan antrean pool (log `load-monitor` hanya aktif di mode load test).

## Catatan teknis

- `LOAD_TEST=true` menggantikan payment gateway dengan gateway tiruan, mematikan email dan rate limit, serta mencatat `load-monitor` tiap 5 detik. Server menolak `LOAD_TEST=true` bila `NODE_ENV=production`.
- Hambatan tersisa yang perlu diukur ulang di VPS: nomor order per outlet (`OutletCounter`) dikunci sampai transaksi order selesai. Bila satu outlet sangat ramai dan CPU sudah jenuh, transaksi di outlet itu saling antre. Di beban wajar (beberapa kasir per outlet) ini tidak masalah.
