// Folder Postman untuk modul Qrave (P1-P6 + P5b): business, outlet, member, plan,
// katalog, meja & QR, order, pembayaran, dapur, dan langganan via Midtrans.
// Dipakai oleh scripts/generate-postman.js.
// Folder 0-16 bisa dijalankan otomatis (Run collection). Folder 17-23 dijalankan
// manual satu per satu (bayar di Midtrans sandbox / buka email aktivasi staf).

const status = (code) => `pm.test('status ${code}', () => pm.response.to.have.status(${code}));`;
const errCode = (code) => `pm.test('error ${code}', () => pm.expect(pm.response.json().error.code).to.eql('${code}'));`;
const save = (variable, path = "data.id") => `pm.collectionVariables.set('${variable}', pm.response.json().${path});`;

const B = "/api/v1/businesses/{{businessId}}";
const O = "/api/v1/outlets/{{outletId}}";

const description = [
  "Bagian Qrave (folder 0. Login s.d. 23. Rekening & Penarikan Dana):",
  "- `ownerEmail`/`ownerPassword`: akun terverifikasi.",
  "- `adminEmail` dan `cashierEmail`: dua akun LAIN yang sudah terdaftar & aktif.",
  "- `superAdminEmail`/`superAdminPassword`: akun dari `npm run db:seed` (folder 15).",
  "- Id (businessId, outletId, productId, dst.) disimpan otomatis. Setiap run membuat business baru, jadi aman diulang.",
  "- `staffInboxEmail`: email ASLI yang inbox-nya bisa dibuka (mis. nama@gmail.com). Setiap run memakai alamat plus baru, mis. nama+staf1712345678@gmail.com, jadi selalu dianggap staf baru.",
  "- Folder 0-16: Run collection berurutan.",
  "- Folder 17 (Midtrans sandbox): jalankan manual. Setelah Checkout, buka `redirectUrl` (lihat Console) di browser, bayar, lalu lanjut ke request berikutnya.",
  "- Folder 19: tempel link/token dari email 'Aktifkan akun kamu' ke variable `setupToken`, lalu jalankan berurutan.",
  "- Folder 20: setelah folder 19 (staf sudah aktif) dan folder 15 (paket BASIC, untuk dapur). Bisa dijalankan sekaligus.",
  "- Folder 21: pelanggan membayar order QR lewat Midtrans sandbox. Butuh paket BASIC/PRO (folder 15 atau 17). Jalankan manual.",
  "- Folder 22: saldo outlet dari pembayaran online. Jalankan setelah folder 21 (A sudah PAID). Set BALANCE_HOLD_DAYS=0 di .env server agar settlement langsung cair.",
  "- Folder 23: rekening & penarikan dana dengan kode OTP email. Jalankan manual setelah folder 22. Salin kode dari email ke variable `otpCode` sebelum request bertanda (pakai kode).",
  "- Folder 24: laporan penjualan outlet (owner/manager). 1-5 semua paket; 6-12 mengaktifkan paket PRO lalu menguji laporan lanjutan. Tanpa from/to = hari ini menurut zona waktu outlet.",
  "- Folder 25: panel super admin (dashboard, business, suspend business, antrean refund, audit log).",
  "- Folder 26: menu habis & refund tunai di kasir (manager). Tombol 'item tidak tersedia' dari dapur: PATCH tiket di folder 16, endpoint .../items/:itemId/unavailable.",
  "- Folder 29: tutup usaha permanen dengan kode OTP (business uji terpisah) dan syarat hapus akun. Salin kode dari email ke `otpCode`.",
  "- Folder 32: stok barang jadi. Jalankan setelah folder 0-16 (memakai productId dan modifierOptionId). 11-14 butuh paket PRO (folder 24).",
  "- Folder 18: isi `midtransServerKey` (Current value saja, JANGAN di-share/commit) untuk mensimulasikan notifikasi dengan signature yang benar.",
  "- Folder 30: isi `pitiWebhookSecret` (whsec_..., Current value saja, JANGAN di-share/commit), sama dengan PITI_WEBHOOK_SECRET di server. Server tanpa PITI_SECRET_KEY atau PITI_WEBHOOK_SECRET menjawab 503.",
  "- Folder 31: onboarding sub-merchant Piti LIVE. Jangan jalankan Create dengan data contoh: request ini membuat merchant sungguhan di akun induk Piti. Perlu akun Multi-Merchant aktif, migrasi terbaru, login OWNER, dan data mitra sebenarnya.",
];

const variables = [
  ["ownerEmail", "owner@example.com"],
  ["ownerPassword", "ganti-password-ini"],
  ["adminEmail", "admin-business@example.com"],
  ["cashierEmail", "kasir@example.com"],
  ["superAdminEmail", "admin@example.com"],
  ["superAdminPassword", "ganti-password-ini"],
  ["businessId", ""],
  ["businessMemberId", ""],
  ["outletId", ""],
  ["outletMemberId", ""],
  ["categoryId", ""],
  ["productId", ""],
  ["variantProductId", ""],
  ["variantId", ""],
  ["variantLargeId", ""],
  ["modifierGroupId", ""],
  ["modifierOptionId", ""],
  ["tableId", ""],
  ["qrToken", ""],
  ["oldQrToken", ""],
  ["proMonthlyPriceId", ""],
  ["freeMonthlyPriceId", ""],
  ["posOrderId", ""],
  ["openBillOrderId", ""],
  ["openBillTotal", ""],
  ["shiftId", ""],
  ["closeBusinessId", ""],
  ["cancelOrderId", ""],
  ["qrOrderId", ""],
  ["qrPaymentId", ""],
  ["posPaymentId", ""],
  ["ticketId", ""],
  ["subscriptionPaymentId", ""],
  ["redirectUrl", ""],
  ["midtransServerKey", ""],
  ["webhookOrderId", ""],
  ["webhookSignature", ""],
  ["pitiWebhookSecret", ""],
  ["pitiSignature", ""],
  ["subMerchantId", ""],
  ["pitiSubMerchantIdempotencyKey", ""],
  ["pitiLiveCreateConfirmed", "NO"],
  ["pitiVerificationPayload", "{}"],
  ["pitiPayoutAccountPayload", "{}"],
  ["pitiDocumentKind", ""],
  ["partnerLegalName", ""],
  ["partnerDisplayName", ""],
  ["partnerOwnerName", ""],
  ["partnerOwnerEmail", ""],
  ["staffInboxEmail", "staf@example.com"],
  ["newStaffEmail", ""],
  ["newStaffMemberId", ""],
  ["setupToken", ""],
  ["staffPassword", "password-staf-baru-123"],
  ["staffOrderId", ""],
  ["staffPaymentId", ""],
  ["staffCancelOrderId", ""],
  ["staffTicketId", ""],
  ["onlineOrderId", ""],
  ["onlinePaymentId", ""],
  ["onlineRedirectUrl", ""],
  ["onlineOrder2Id", ""],
  ["onlinePayment2Id", ""],
  ["onlineOrder3Id", ""],
  ["otpCode", ""],
  ["bankAccountId", ""],
  ["withdrawalId", ""],
  ["soldOutOrderId", ""],
  ["stockOrderId", ""],
  ["soldOutPaymentId", ""],
  ["refundItemId", ""],
].map(([key, value]) => ({ key, value }));

const folders = (req) => {
  // Helper ringkas: status yang diharapkan + baris test tambahan.
  const r = (name, method, path, { body, rawBody, file, code = 200, description, test = [], pre, headers } = {}) =>
    req(name, method, path, {
      ...(body !== undefined && { body }),
      ...(rawBody !== undefined && { rawBody }),
      ...(file && { file }),
      ...(headers && { headers }),
      ...(description && { description }),
      ...(pre && { pre }),
      test: [status(code), ...test],
    });
  const login = (name, emailVar, passwordVar) =>
    r(name, "POST", "/api/v1/auth/login", { body: { email: `{{${emailVar}}}`, password: `{{${passwordVar}}}` } });

  return [
    {
      name: "0. Login",
      description: "Login sebagai owner. Cookie sesi disimpan otomatis oleh Postman.",
      item: [login("Login Owner", "ownerEmail", "ownerPassword")],
    },
    {
      name: "1. Plan",
      item: [
        r("List Plans (publik)", "GET", "/api/v1/plans", {
          test: [
            "const plans = pm.response.json().data;",
            "pm.test('3 paket', () => pm.expect(plans.map(p => p.code)).to.eql(['FREE','BASIC','PRO']));",
            "const priceOf = (code) => plans.find(p => p.code === code).prices.find(x => x.interval === 'MONTHLY').id;",
            "pm.collectionVariables.set('proMonthlyPriceId', priceOf('PRO'));",
            "pm.collectionVariables.set('freeMonthlyPriceId', priceOf('FREE'));",
          ],
        }),
      ],
    },
    {
      name: "2. Business",
      item: [
        r("Create Business", "POST", "/api/v1/businesses", {
          body: { name: "Kopi Senja {{$timestamp}}", phone: "081234567890", address: "Jl. Mawar No. 1" },
          code: 201,
          description: "Pembuat otomatis jadi OWNER + subscription FREE.",
          test: [save("businessId")],
        }),
        r("List My Businesses", "GET", "/api/v1/businesses"),
        r("Business Detail", "GET", B, {
          description: "Berisi entitlement (paket, limit, fitur).",
          test: ["pm.test('paket FREE', () => pm.expect(pm.response.json().data.entitlement.plan.code).to.eql('FREE'));"],
        }),
        r("Update Business", "PATCH", B, { body: { legalName: "PT Kopi Senja Indonesia" } }),
        r("Update Business - Body Kosong (400)", "PATCH", B, { body: {}, code: 400 }),
      ],
    },
    {
      name: "3. Business Member",
      item: [
        r("Add Admin", "POST", `${B}/members`, {
          body: { email: "{{adminEmail}}" },
          code: 201,
          description: "Email harus user yang sudah terdaftar & aktif. Khusus OWNER.",
          test: [save("businessMemberId")],
        }),
        r("Add Admin - Email Belum Terdaftar (404)", "POST", `${B}/members`, {
          body: { email: "belum-daftar-{{$timestamp}}@example.com" },
          code: 404,
        }),
        r("List Members", "GET", `${B}/members`),
        r("Remove Admin", "DELETE", `${B}/members/{{businessMemberId}}`, {
          code: 204,
          description: "Admin dihapus lagi supaya kuota user paket FREE (maks 2) cukup untuk kasir di folder 5.",
        }),
      ],
    },
    {
      name: "4. Outlet",
      item: [
        r("Create Outlet", "POST", `${B}/outlets`, {
          body: { name: "Outlet Pusat", code: "PST-{{$randomInt}}", address: "Jl. Mawar No. 1", timezone: "Asia/Jakarta" },
          code: 201,
          description: "Otomatis membuat saldo 0 + charge setting NONE.",
          test: [save("outletId")],
        }),
        r("Create Outlet Kedua - Melebihi Kuota FREE (403)", "POST", `${B}/outlets`, {
          body: { name: "Outlet Dua", code: "DUA-{{$randomInt}}" },
          code: 403,
          test: [errCode("plan_limit_reached")],
        }),
        r("List Outlets", "GET", `${B}/outlets?page=1&pageSize=20`, {
          description: "Filter: `search` (nama atau kode), `active=true|false`.",
        }),
        r("Outlet Detail", "GET", O),
        r("Update Outlet", "PATCH", O, { body: { phone: "0211234567" } }),
        r("Nonaktifkan Outlet", "PATCH", `${B}/outlets/{{outletId}}/status`, { body: { active: false } }),
        r("Aktifkan Outlet", "PATCH", `${B}/outlets/{{outletId}}/status`, { body: { active: true } }),
      ],
    },
    {
      name: "5. Outlet Member",
      item: [
        r("Add Cashier", "POST", `${O}/members`, {
          body: { email: "{{cashierEmail}}", role: "CASHIER" },
          code: 201,
          description: "Email harus user yang sudah terdaftar & aktif.",
          test: [save("outletMemberId")],
        }),
        r("List Outlet Members", "GET", `${O}/members?page=1&pageSize=20`, {
          description: "Filter: `search` (nama atau email), `role`.",
        }),
        r("Update Role → KITCHEN_STAFF", "PATCH", `${O}/members/{{outletMemberId}}`, { body: { role: "KITCHEN_STAFF" } }),
        r("Remove Outlet Member", "DELETE", `${O}/members/{{outletMemberId}}`, { code: 204 }),
        r("Add Staf Baru - Tanpa Nama (400)", "POST", `${O}/members`, {
          pre: [
            "// Alamat plus baru tiap run: nama@gmail.com → nama+staf<timestamp>@gmail.com",
            "const base = pm.collectionVariables.get('staffInboxEmail');",
            "const [local, domain] = base.split('@');",
            "pm.collectionVariables.set('newStaffEmail', `${local}+staf${Date.now()}@${domain}`.toLowerCase());",
            "pm.collectionVariables.set('setupToken', '');",
          ],
          body: { email: "{{newStaffEmail}}", role: "CASHIER" },
          code: 400,
          description: "Email belum terdaftar → nama wajib untuk membuat akun staf.",
          test: ["pm.test('name wajib', () => pm.expect(pm.response.json().error.fields.name).to.eql(['required_for_new_account']));"],
        }),
        r("Add Staf Baru (akun dibuat)", "POST", `${O}/members`, {
          body: { email: "{{newStaffEmail}}", name: "Kasir Baru", role: "CASHIER" },
          code: 201,
          description: "Akun dibuat tanpa password; staf menerima email 'Aktifkan akun kamu' (berlaku 7 hari). Lanjutkan di folder 19.",
          test: [
            save("newStaffMemberId"),
            "const d = pm.response.json().data;",
            "pm.test('akun dibuat', () => pm.expect(d.accountCreated).to.eql(true));",
            "pm.test('belum aktivasi', () => pm.expect(d.user.emailVerifiedAt).to.eql(null));",
            "console.log('Email aktivasi dikirim ke:', d.user.email);",
          ],
        }),
        r("Kirim Ulang Link - Terlalu Cepat (429)", "POST", `${O}/members/{{newStaffMemberId}}/resend-setup`, {
          code: 429,
          description: "Jeda 1 menit antar kirim. Setelah 1 menit → 204 dan link lama tidak berlaku.",
          test: [errCode("too_many_requests")],
        }),
      ],
    },
    {
      name: "6. Charge Setting",
      item: [
        r("Get Charge Setting", "GET", `${O}/charge-setting`),
        r("Replace Charge Setting", "PUT", `${O}/charge-setting`, {
          body: {
            tax: { mode: "ADDED", name: "PB1", rate: 10 },
            serviceCharge: { mode: "ADDED", name: "Service", rate: 5 },
          },
          description: "Setting lama ditutup (effectiveUntil = now), setting baru berlaku mulai sekarang.",
        }),
        r("Replace Charge Setting - Tanpa Nama (400)", "PUT", `${O}/charge-setting`, {
          body: { tax: { mode: "ADDED", rate: 10 }, serviceCharge: { mode: "NONE" } },
          code: 400,
        }),
      ],
    },
    {
      name: "7. Katalog - Category",
      item: [
        r("Create Category", "POST", `${B}/categories`, {
          body: { name: "Kopi", sortOrder: 1 },
          code: 201,
          test: [save("categoryId")],
        }),
        r("Create Category - Nama Duplikat (409)", "POST", `${B}/categories`, { body: { name: "Kopi" }, code: 409 }),
        r("List Categories", "GET", `${B}/categories`),
        r("Update Category", "PATCH", `${B}/categories/{{categoryId}}`, { body: { description: "Aneka kopi" } }),
      ],
    },
    {
      name: "8. Katalog - Product & Variant",
      item: [
        r("Create Product", "POST", `${B}/products`, {
          body: { name: "Kopi Susu", sku: "KS-01", description: "Kopi susu gula aren", categoryId: "{{categoryId}}" },
          code: 201,
          test: [save("productId")],
        }),
        r("Create Product - Kategori Tidak Valid (400)", "POST", `${B}/products`, {
          body: { name: "X", categoryId: "00000000-0000-4000-8000-000000000000" },
          code: 400,
          test: [errCode("invalid_reference")],
        }),
        r("List Products", "GET", `${B}/products?page=1&pageSize=20&search=kopi`),
        r("Product Detail", "GET", `${B}/products/{{productId}}`),
        r("Update Product", "PATCH", `${B}/products/{{productId}}`, {
          body: { description: "Kopi susu gula aren, es batu sedikit" },
        }),
        r("Upload Foto Produk", "PUT", `${B}/products/{{productId}}/image`, {
          file: "image",
          description: "multipart/form-data, field `image`: JPEG/PNG/WebP maks 5 MB. Pilih file di tab Body sebelum dijalankan.",
          test: ["pm.test('ada URL foto', () => pm.expect(pm.response.json().data.image.small).to.include('-sm.webp'));"],
        }),
        r("Upload Foto Produk - Tanpa File (400)", "PUT", `${B}/products/{{productId}}/image`, {
          code: 400,
          test: [errCode("validation_failed")],
        }),
        r("Hapus Foto Produk", "DELETE", `${B}/products/{{productId}}/image`, {
          test: ["pm.test('foto kosong', () => pm.expect(pm.response.json().data.image).to.eql(null));"],
        }),
        r("Create Product Bervarian", "POST", `${B}/products`, {
          body: { name: "Latte", categoryId: "{{categoryId}}" },
          code: 201,
          test: [save("variantProductId")],
        }),
        r("Create Variant Regular", "POST", `${B}/products/{{variantProductId}}/variants`, {
          body: { name: "Regular", sortOrder: 1 },
          code: 201,
          test: [save("variantId")],
        }),
        r("Create Variant Large", "POST", `${B}/products/{{variantProductId}}/variants`, {
          body: { name: "Large", sortOrder: 2 },
          code: 201,
          test: [save("variantLargeId")],
        }),
        r("Update Variant", "PATCH", `${B}/products/{{variantProductId}}/variants/{{variantLargeId}}`, {
          body: { name: "Besar" },
        }),
      ],
    },
    {
      name: "9. Katalog - Modifier",
      item: [
        r("Create Modifier Group", "POST", `${B}/modifier-groups`, {
          body: { name: "Tingkat Gula", minSelection: 1, maxSelection: 1 },
          code: 201,
          description: "required otomatis true karena minSelection > 0.",
          test: [save("modifierGroupId")],
        }),
        r("Create Modifier Group - Min > Max (400)", "POST", `${B}/modifier-groups`, {
          body: { name: "Salah", minSelection: 2, maxSelection: 1 },
          code: 400,
        }),
        r("Create Option Normal", "POST", `${B}/modifier-groups/{{modifierGroupId}}/options`, {
          body: { name: "Normal", priceAdjustment: 0, sortOrder: 1 },
          code: 201,
          test: [save("modifierOptionId")],
        }),
        r("Create Option Extra Manis", "POST", `${B}/modifier-groups/{{modifierGroupId}}/options`, {
          body: { name: "Extra Manis", priceAdjustment: 2000, sortOrder: 2 },
          code: 201,
        }),
        r("Update Option", "PATCH", `${B}/modifier-groups/{{modifierGroupId}}/options/{{modifierOptionId}}`, {
          body: { name: "Gula Normal" },
        }),
        r("Update Modifier Group", "PATCH", `${B}/modifier-groups/{{modifierGroupId}}`, { body: { maxSelection: 2 } }),
        r("List Modifier Groups", "GET", `${B}/modifier-groups`),
        r("Pasang Modifier ke Produk", "PUT", `${B}/products/{{productId}}/modifier-groups`, {
          body: { modifierGroupIds: ["{{modifierGroupId}}"] },
          description: "Urutan array = urutan tampil. [] = lepas semua.",
        }),
      ],
    },
    {
      name: "10. Harga Outlet & Menu",
      item: [
        r("Set Harga Produk", "PUT", `${O}/products/{{productId}}/price`, { body: { price: 20000, active: true } }),
        r("Aktifkan Produk Bervarian di Outlet", "PUT", `${O}/products/{{variantProductId}}/price`, {
          body: { price: 0, active: true },
          description: "Produk bervarian tetap perlu diaktifkan di outlet; harga jualnya diambil dari varian.",
        }),
        r("Set Harga Varian Regular", "PUT", `${O}/variants/{{variantId}}/price`, { body: { price: 25000 } }),
        r("Set Harga Varian Large", "PUT", `${O}/variants/{{variantLargeId}}/price`, { body: { price: 30000 } }),
        r("Set Harga - Desimal > 2 (400)", "PUT", `${O}/products/{{productId}}/price`, {
          body: { price: 1000.123 },
          code: 400,
        }),
        r("List Produk untuk Kelola Harga", "GET", `${O}/products`),
        r("Menu Outlet", "GET", `${O}/menu`, {
          test: [
            "const menu = pm.response.json().data;",
            "pm.test('ada kategori Kopi', () => pm.expect(menu.categories[0].name).to.eql('Kopi'));",
            "pm.test('2 produk di menu', () => pm.expect(menu.categories[0].products.length).to.eql(2));",
          ],
        }),
      ],
    },
    {
      name: "11. Meja & QR",
      description: "Kelola meja (MANAGER ke atas) dan endpoint publik yang dibuka pelanggan saat scan QR.",
      item: [
        r("Create Table", "POST", `${O}/tables`, {
          body: { name: "Meja {{$randomInt}}", capacity: 4 },
          code: 201,
          description: "qrToken dibuat otomatis; qrUrl = link yang dicetak jadi QR.",
          test: [save("tableId"), save("qrToken", "data.qrToken")],
        }),
        r("List Tables", "GET", `${O}/tables`),
        r("Update Table", "PATCH", `${O}/tables/{{tableId}}`, { body: { capacity: 6 } }),
        r("Public - Scan QR", "GET", "/api/v1/public/tables/{{qrToken}}", {
          description: "Tanpa login. Berisi business, outlet, meja, dan menu. `onlinePayment` = tombol 'Bayar online' boleh tampil (paket mendukung DAN gateway order aktif; PAYMENT_GATEWAY_ORDER=none → false).",
          test: [
            "pm.test('ada menu', () => pm.expect(pm.response.json().data.menu.categories.length > 0).to.eql(true));",
            "pm.test('onlinePayment boolean', () => pm.expect(typeof pm.response.json().data.onlinePayment).to.eql('boolean'));",
          ],
        }),
        r("Rotate QR", "POST", `${O}/tables/{{tableId}}/rotate-qr`, {
          description: "Token lama langsung tidak berlaku.",
          test: [
            "pm.collectionVariables.set('oldQrToken', pm.collectionVariables.get('qrToken'));",
            save("qrToken", "data.qrToken"),
          ],
        }),
        r("Public - Token Lama (404)", "GET", "/api/v1/public/tables/{{oldQrToken}}", { code: 404 }),
        r("Public - Token Baru", "GET", "/api/v1/public/tables/{{qrToken}}"),
      ],
    },
    {
      name: "12. Order POS",
      description: "Order dari kasir: langsung PLACED dan tiket dapur dibuat. Pajak 10% + service 5% dari folder 6.",
      item: [
        r("Create POS Order", "POST", `${O}/orders`, {
          body: {
            orderType: "DINE_IN",
            tableId: "{{tableId}}",
            customerName: "Budi",
            items: [
              { productId: "{{productId}}", quantity: 2, modifierOptionIds: ["{{modifierOptionId}}"], notes: "Es sedikit" },
              { productId: "{{variantProductId}}", variantId: "{{variantId}}", quantity: 1 },
            ],
          },
          code: 201,
          description: "Kopi Susu 2 x 20.000 + Latte Regular 25.000 = 65.000; service 3.250; pajak 6.825 → total 75.075.",
          test: [
            save("posOrderId"),
            "const o = pm.response.json().data;",
            "pm.test('status PLACED', () => pm.expect(o.status).to.eql('PLACED'));",
            "pm.test('total 75075', () => pm.expect(Number(o.total)).to.eql(75075));",
          ],
        }),
        r("Create POS Order - Modifier Wajib Kosong (400)", "POST", `${O}/orders`, {
          body: { orderType: "TAKEAWAY", items: [{ productId: "{{productId}}", quantity: 1 }] },
          code: 400,
        }),
        r("Create POS Order (untuk dibatalkan)", "POST", `${O}/orders`, {
          body: { orderType: "TAKEAWAY", items: [{ productId: "{{productId}}", quantity: 1, modifierOptionIds: ["{{modifierOptionId}}"] }] },
          code: 201,
          test: [save("cancelOrderId")],
        }),
        r("Cancel Order", "POST", `${O}/orders/{{cancelOrderId}}/cancel`, {
          body: { reason: "Pelanggan batal" },
          test: ["pm.test('CANCELLED', () => pm.expect(pm.response.json().data.status).to.eql('CANCELLED'));"],
        }),
        r("List Orders", "GET", `${O}/orders?page=1&pageSize=20`),
        r("List Orders - Filter PLACED", "GET", `${O}/orders?status=PLACED`),
        r("List Orders - Cari Nomor Order", "GET", `${O}/orders?search=0001`, {
          description: "`search` = nomor order, boleh sebagian. Bisa digabung `status`, `tableId`, `from`, `to`.",
        }),
        r("Order Detail", "GET", `${O}/orders/{{posOrderId}}`),
        r("Complete Sebelum Siap (409)", "PATCH", `${O}/orders/{{posOrderId}}/status`, {
          body: { status: "COMPLETED" },
          code: 409,
          test: [errCode("invalid_status_transition")],
        }),
      ],
    },
    {
      name: "13. Order QR (Publik)",
      description: "Pelanggan scan QR meja (tanpa login). Order masuk PENDING_PAYMENT, belum ke dapur sampai dibayar.",
      item: [
        r("Public - Create QR Order", "POST", "/api/v1/public/tables/{{qrToken}}/orders", {
          body: { customerName: "Sari", items: [{ productId: "{{productId}}", quantity: 1, modifierOptionIds: ["{{modifierOptionId}}"] }] },
          code: 201,
          description: "Kopi Susu 20.000; service 1.000; pajak 2.100 → total 23.100.",
          test: [
            save("qrOrderId"),
            "pm.test('PENDING_PAYMENT', () => pm.expect(pm.response.json().data.status).to.eql('PENDING_PAYMENT'));",
          ],
        }),
        r("Public - Lihat Order Sendiri", "GET", "/api/v1/public/tables/{{qrToken}}/orders/{{qrOrderId}}"),
        r("Public - Token Salah (404)", "GET", "/api/v1/public/tables/token-salah/orders/{{qrOrderId}}", { code: 404 }),
      ],
    },
    {
      name: "14. Pembayaran Manual",
      description: "Kasir mencatat pembayaran (tunai / EDC / QRIS statis). 1 order = 1 pembayaran PAID. Pembayaran tunai wajib ada shift kasir yang buka.",
      item: [
        r("Buka Shift Kasir", "POST", `${O}/shifts`, {
          body: { openingCash: 200000, notes: "Modal awal" },
          code: 201,
          description: "Kasir ke atas. Satu shift buka per outlet. Tanpa shift buka, bayar/refund tunai ditolak 409 shift_not_open. Lihat folder 28.",
          test: [save("shiftId"), "pm.test('OPEN', () => pm.expect(pm.response.json().data.status).to.eql('OPEN'));"],
        }),
        r("Bayar Tunai - Uang Kurang (400)", "POST", `${O}/orders/{{qrOrderId}}/payments`, {
          body: { method: "CASH", cashReceived: 10000 },
          code: 400,
          test: [errCode("insufficient_cash")],
        }),
        r("Bayar Tunai Order QR", "POST", `${O}/orders/{{qrOrderId}}/payments`, {
          body: { method: "CASH", cashReceived: 50000 },
          headers: [{ key: "Idempotency-Key", value: "pay-{{qrOrderId}}" }],
          code: 201,
          description: "Order QR yang dibayar → PLACED dan masuk dapur. Kembalian dihitung server. Header `Idempotency-Key` (opsional) membuat request aman dikirim ulang.",
          test: [
            save("qrPaymentId", "data.payment.id"),
            "const d = pm.response.json().data;",
            "pm.test('kembalian 26900', () => pm.expect(Number(d.payment.changeAmount)).to.eql(26900));",
            "pm.test('order PLACED', () => pm.expect(d.order.status).to.eql('PLACED'));",
          ],
        }),
        r("Bayar Tunai - Kirim Ulang dengan Idempotency-Key yang Sama", "POST", `${O}/orders/{{qrOrderId}}/payments`, {
          body: { method: "CASH", cashReceived: 50000 },
          headers: [{ key: "Idempotency-Key", value: "pay-{{qrOrderId}}" }],
          code: 201,
          description: "Meniru koneksi putus lalu kasir mengirim ulang: respons pertama dikirim lagi (header `Idempotent-Replayed: true`), tidak ada pembayaran kedua.",
          test: [
            "pm.test('replay', () => pm.expect(pm.response.headers.get('Idempotent-Replayed')).to.eql('true'));",
            "pm.test('payment sama', () => pm.expect(pm.response.json().data.payment.id).to.eql(pm.collectionVariables.get('qrPaymentId')));",
          ],
        }),
        r("Bayar Lagi (409)", "POST", `${O}/orders/{{qrOrderId}}/payments`, {
          body: { method: "QRIS" },
          code: 409,
          test: [errCode("order_already_paid")],
        }),
        r("Refund Pembayaran Order QR", "POST", `${O}/payments/{{qrPaymentId}}/refund`, {
          body: { reason: "Salah pesan" },
          description: "MANAGER ke atas. Order otomatis CANCELLED, tiket dapur dibatalkan.",
          test: ["pm.test('order CANCELLED', () => pm.expect(pm.response.json().data.order.status).to.eql('CANCELLED'));"],
        }),
        r("Bayar QRIS Order POS", "POST", `${O}/orders/{{posOrderId}}/payments`, {
          body: { method: "QRIS", notes: "Ref 123456" },
          code: 201,
          test: [save("posPaymentId", "data.payment.id")],
        }),
      ],
    },
    {
      name: "15. Super Admin",
      description: "Butuh akun SUPER_ADMIN (dari npm run db:seed). Paket BASIC dibutuhkan folder 16 (fitur dapur).",
      item: [
        login("Login Super Admin", "superAdminEmail", "superAdminPassword"),
        r("Aktifkan Paket - Gratis Tanpa Alasan (400)", "POST", "/api/v1/admin/businesses/{{businessId}}/subscription", {
          body: { mode: "COMPLIMENTARY", planCode: "BASIC", interval: "MONTHLY" },
          code: 400,
          description: "mode COMPLIMENTARY wajib menyertakan reason (tercatat di audit log).",
          test: [errCode("validation_failed")],
        }),
        r("Aktifkan Paket BASIC (sudah transfer)", "POST", "/api/v1/admin/businesses/{{businessId}}/subscription", {
          body: {
            mode: "PAID",
            planCode: "BASIC",
            interval: "MONTHLY",
            amount: 99000,
            method: "BANK_TRANSFER",
            paidAt: "2026-12-01T10:00:00+07:00",
            reference: "TRF-{{$timestamp}}",
          },
          code: 201,
          description:
            "Aktivasi manual setelah owner membayar di luar gateway. Pembayaran dicatat (provider manual), invoice terbit, email 'Pembayaran berhasil' ke OWNER. FREE otomatis di-CANCELLED. Tanpa pembayaran: mode COMPLIMENTARY + reason (tanpa invoice).",
          test: [
            save("invoiceId", "data.invoice.id"),
            "pm.test('invoice terbit', () => pm.expect(pm.response.json().data.invoice.number.startsWith('INV/')).to.eql(true));",
          ],
        }),
        r("Detail Invoice (Super Admin)", "GET", "/api/v1/admin/invoices/{{invoiceId}}", {
          description: "Super admin bisa membuka invoice business mana pun. Daftar per business: GET /admin/businesses/:id/invoices.",
          test: ["pm.test('provider manual', () => pm.expect(pm.response.json().data.payment.provider).to.eql('manual'));"],
        }),
        r("Jalankan Job Langganan", "POST", "/api/v1/admin/subscriptions/run-jobs", {
          description:
            "Sama dengan job terjadwal: email pengingat H-7/H-3/H-1, periode habis → PAST_DUE (masa tenggang 3 hari), tenggang habis → EXPIRED + paket FREE.",
          test: [
            "const d = pm.response.json().data;",
            "pm.test('ada hitungan expired, pastDue, reminded', () => pm.expect([typeof d.expired, typeof d.pastDue, typeof d.reminded]).to.eql(['number', 'number', 'number']));",
          ],
        }),
        login("Login Owner Lagi", "ownerEmail", "ownerPassword"),
        r("Cek Paket Business", "GET", B, {
          test: ["pm.test('paket BASIC', () => pm.expect(pm.response.json().data.entitlement.plan.code).to.eql('BASIC'));"],
        }),
        r("Daftar Invoice Langganan", "GET", `${B}/subscription/invoices`, {
          description: "OWNER/ADMIN. Satu invoice per pembayaran lunas (gateway atau manual), terbaru dulu. Query: page, pageSize.",
          test: ["pm.test('invoice tadi ada', () => pm.expect(pm.response.json().data.map((i) => i.id)).to.include(pm.collectionVariables.get('invoiceId')));"],
        }),
        r("Detail Invoice Langganan", "GET", `${B}/subscription/invoices/{{invoiceId}}`, {
          description: "Data lengkap untuk ditampilkan / dicetak frontend: penerbit (null bila env INVOICE_ISSUER_* kosong), ditagihkan ke, paket & periode, rincian harga, pembayaran.",
          test: [
            "const i = pm.response.json().data;",
            "pm.test('lunas', () => pm.expect(i.status).to.eql('PAID'));",
            "pm.test('total 99000', () => pm.expect(i.total).to.eql('99000'));",
          ],
        }),
      ],
    },
    {
      name: "16. Dapur (KDS)",
      description: "Fitur paket BASIC/PRO. Status tiket maju PENDING → IN_PROGRESS → READY dan status order ikut maju otomatis.",
      item: [
        r("List Tiket Aktif", "GET", `${O}/kitchen/tickets`, {
          test: [
            "const t = pm.response.json().data.find(x => x.order.id === pm.collectionVariables.get('posOrderId'));",
            "pm.test('tiket order POS ada', () => pm.expect(!!t).to.eql(true));",
            "if (t) pm.collectionVariables.set('ticketId', t.id);",
          ],
        }),
        r("List Tiket - Polling updatedSince", "GET", `${O}/kitchen/tickets?updatedSince=2020-01-01T00:00:00Z`, {
          description: "Pakai meta.serverTime dari response sebelumnya sebagai updatedSince berikutnya.",
        }),
        r("Mulai Masak (IN_PROGRESS)", "PATCH", `${O}/kitchen/tickets/{{ticketId}}`, {
          body: { status: "IN_PROGRESS" },
          test: ["pm.test('IN_PROGRESS', () => pm.expect(pm.response.json().data.status).to.eql('IN_PROGRESS'));"],
        }),
        r("Order Jadi IN_PREPARATION", "GET", `${O}/orders/{{posOrderId}}`, {
          test: ["pm.test('IN_PREPARATION', () => pm.expect(pm.response.json().data.status).to.eql('IN_PREPARATION'));"],
        }),
        r("Selesai Masak (READY)", "PATCH", `${O}/kitchen/tickets/{{ticketId}}`, {
          body: { status: "READY" },
          test: ["pm.test('READY', () => pm.expect(pm.response.json().data.status).to.eql('READY'));"],
        }),
        r("Mundur ke IN_PROGRESS (409)", "PATCH", `${O}/kitchen/tickets/{{ticketId}}`, {
          body: { status: "IN_PROGRESS" },
          code: 409,
        }),
        r("Sajikan (SERVED)", "PATCH", `${O}/orders/{{posOrderId}}/status`, {
          body: { status: "SERVED" },
          test: ["pm.test('SERVED', () => pm.expect(pm.response.json().data.status).to.eql('SERVED'));"],
        }),
        r("Selesaikan (COMPLETED)", "PATCH", `${O}/orders/{{posOrderId}}/status`, {
          body: { status: "COMPLETED" },
          description: "Hanya bisa bila sudah dibayar (folder 14).",
          test: ["pm.test('COMPLETED', () => pm.expect(pm.response.json().data.status).to.eql('COMPLETED'));"],
        }),
      ],
    },
    {
      name: "17. Langganan via Midtrans (Sandbox)",
      description: [
        "Jalankan MANUAL satu per satu (butuh MIDTRANS_SERVER_KEY sandbox di .env backend).",
        "1. Checkout PRO → buka `redirectUrl` (tab Variables / Console) di browser.",
        "2. Bayar di halaman Snap, mis. kartu 4811 1111 1111 1114, CVV 123, masa berlaku bulan/tahun mendatang, OTP 112233.",
        "3. Cek Status Pembayaran → PAID (backend menyinkronkan sendiri ke Midtrans, tidak perlu ngrok).",
        "4. Cek Paket → PRO.",
      ].join("\n"),
      item: [
        r("Checkout Paket FREE (400)", "POST", `${B}/subscription/checkout`, {
          body: { planPriceId: "{{freeMonthlyPriceId}}" },
          code: 400,
          test: [errCode("plan_price_not_payable")],
        }),
        r("Checkout PRO Bulanan", "POST", `${B}/subscription/checkout`, {
          body: { planPriceId: "{{proMonthlyPriceId}}" },
          code: 201,
          description: "Hanya OWNER. Membuat subscription & pembayaran PENDING, berlaku 15 menit.",
          test: [
            save("subscriptionPaymentId", "data.paymentId"),
            save("redirectUrl", "data.redirectUrl"),
            "pm.test('ada snapToken', () => pm.expect(!!pm.response.json().data.snapToken).to.eql(true));",
            "console.log('Buka & bayar di browser:', pm.response.json().data.redirectUrl);",
          ],
        }),
        r("Cek Status Pembayaran", "GET", `${B}/subscription/payments/{{subscriptionPaymentId}}`, {
          description: "Masih PENDING → backend cek ke Midtrans. Jalankan setelah membayar; ulangi bila masih PENDING.",
          test: [
            "const p = pm.response.json().data;",
            "console.log('status pembayaran:', p.status, '| subscription:', p.subscription.status);",
            "pm.test('PAID', () => pm.expect(p.status).to.eql('PAID'));",
            "pm.test('subscription ACTIVE', () => pm.expect(p.subscription.status).to.eql('ACTIVE'));",
          ],
        }),
        r("Cek Paket Business", "GET", B, {
          test: [
            "const e = pm.response.json().data.entitlement;",
            "pm.test('paket PRO', () => pm.expect(e.plan.code).to.eql('PRO'));",
            "console.log('aktif sampai:', e.currentPeriodEnd);",
          ],
        }),
      ],
    },
    {
      name: "18. Webhook Midtrans",
      description: [
        "Endpoint yang dipanggil server Midtrans. Untuk Midtrans sungguhan, daftarkan URL publik (ngrok) di",
        "Dashboard → Settings → Payment → Notification URL: https://<domain>/api/v1/webhooks/midtrans",
        "Request 'Simulasi' butuh variable `midtransServerKey` (isi di Current value, jangan di-share).",
      ].join("\n"),
      item: [
        r("Signature Salah (401)", "POST", "/api/v1/webhooks/midtrans", {
          body: {
            order_id: "SUB-{{subscriptionPaymentId}}",
            status_code: "200",
            gross_amount: "249000.00",
            transaction_status: "settlement",
            signature_key: "signature-palsu",
          },
          code: 401,
          test: [errCode("invalid_signature")],
        }),
        r("Simulasi Notifikasi (signature benar)", "POST", "/api/v1/webhooks/midtrans", {
          pre: [
            "const key = pm.collectionVariables.get('midtransServerKey');",
            "if (!key) console.warn('midtransServerKey kosong: request ini akan 401.');",
            "const orderId = 'SUB-' + pm.collectionVariables.get('subscriptionPaymentId');",
            "pm.collectionVariables.set('webhookOrderId', orderId);",
            "pm.collectionVariables.set('webhookSignature', CryptoJS.SHA512(orderId + '200' + '249000.00' + key).toString(CryptoJS.enc.Hex));",
          ],
          body: {
            order_id: "{{webhookOrderId}}",
            status_code: "200",
            gross_amount: "249000.00",
            transaction_status: "settlement",
            signature_key: "{{webhookSignature}}",
          },
          description: "Backend TIDAK percaya body: status diambil ulang dari Midtrans. Bila sudah PAID, notifikasi diabaikan (idempoten) → tetap 200.",
        }),
        r("order_id Tidak Dikenal (200, diabaikan)", "POST", "/api/v1/webhooks/midtrans", {
          pre: [
            "const key = pm.collectionVariables.get('midtransServerKey');",
            "pm.collectionVariables.set('webhookSignature', CryptoJS.SHA512('payment_notif_test' + '200' + '10000.00' + key).toString(CryptoJS.enc.Hex));",
          ],
          body: {
            order_id: "payment_notif_test",
            status_code: "200",
            gross_amount: "10000.00",
            transaction_status: "settlement",
            signature_key: "{{webhookSignature}}",
          },
          description: "Seperti tombol 'Send test notification' di dashboard Midtrans.",
        }),
      ],
    },
    {
      name: "19. Aktivasi Akun Staf (manual)",
      description: [
        "Lanjutan folder 5 (Add Staf Baru). Jalankan manual:",
        "1. Buka email 'Aktifkan akun kamu' di inbox `staffInboxEmail`.",
        "2. Salin link tombol 'Buat Password' (atau token-nya saja) ke variable `setupToken`.",
        "3. Jalankan request di folder ini berurutan.",
        "Di frontend, link membuka halaman /set-password yang memanggil POST /auth/reset-password.",
      ].join("\n"),
      item: [
        r("Login Staf - Sebelum Aktivasi (401)", "POST", "/api/v1/auth/login", {
          body: { email: "{{newStaffEmail}}", password: "{{staffPassword}}" },
          code: 401,
        }),
        r("Staf Buat Password", "POST", "/api/v1/auth/reset-password", {
          pre: [
            "const t = pm.collectionVariables.get('setupToken');",
            "if (!t) console.warn('setupToken kosong: tempel link dari email ke collection variable.');",
            "if (t && t.includes('token=')) {",
            "  pm.collectionVariables.set('setupToken', decodeURIComponent(t.split('token=')[1].split('&')[0]));",
            "}",
          ],
          body: { token: "{{setupToken}}", newPassword: "{{staffPassword}}" },
          description: "Endpoint yang sama dengan reset password. Email otomatis terverifikasi.",
        }),
        r("Login Staf Baru", "POST", "/api/v1/auth/login", {
          body: { email: "{{newStaffEmail}}", password: "{{staffPassword}}" },
        }),
        r("Staf Lihat Outlet", "GET", O, {
          test: ["pm.test('role CASHIER', () => pm.expect(pm.response.json().data.myRole).to.eql('CASHIER'));"],
        }),
        login("Login Owner Lagi", "ownerEmail", "ownerPassword"),
        r("Kirim Ulang Link - Sudah Aktif (409)", "POST", `${O}/members/{{newStaffMemberId}}/resend-setup`, {
          code: 409,
          test: [errCode("account_already_active")],
        }),
        r("List Members - Sudah Aktif", "GET", `${O}/members`, {
          test: [
            "const m = pm.response.json().data.find(x => x.id === pm.collectionVariables.get('newStaffMemberId'));",
            "pm.test('emailVerifiedAt terisi', () => pm.expect(m.user.emailVerifiedAt !== null).to.eql(true));",
          ],
        }),
      ],
    },
    {
      name: "20. Uji Peran Staf",
      description: [
        "Syarat: folder 19 selesai (staf sudah membuat password) dan folder 15 (paket BASIC, fitur dapur).",
        "A. Staf sebagai KASIR: boleh order & terima bayar; tidak boleh kelola meja, harga, member, refund, atau dapur.",
        "B. Owner mengubah role staf → KITCHEN_STAFF.",
        "C. Staf sebagai DAPUR: boleh memasak & mengubah status order; tidak boleh membuat order.",
        "D. Owner menghapus staf → akses outlet langsung hilang walau staf masih login.",
      ].join("\n"),
      item: [
        // A. Kasir
        login("A1. Login Staf (Kasir)", "newStaffEmail", "staffPassword"),
        r("A2. Lihat Menu Outlet", "GET", `${O}/menu`),
        r("A3. Lihat Daftar Meja", "GET", `${O}/tables`),
        r("A4. Buat Meja (403)", "POST", `${O}/tables`, {
          body: { name: "Meja Kasir" },
          code: 403,
          description: "Kelola meja khusus MANAGER ke atas.",
        }),
        r("A5. Ubah Harga Produk (403)", "PUT", `${O}/products/{{productId}}/price`, { body: { price: 1000 }, code: 403 }),
        r("A6. Ubah Pajak (403)", "PUT", `${O}/charge-setting`, {
          body: { tax: { mode: "NONE" }, serviceCharge: { mode: "NONE" } },
          code: 403,
        }),
        r("A7. Lihat Member Outlet (403)", "GET", `${O}/members`, { code: 403 }),
        r("A8. Lihat Detail Business (404)", "GET", B, {
          code: 404,
          description: "Staf outlet bukan anggota business → business dianggap tidak ada.",
        }),
        r("A9. Kasir Buat Order POS", "POST", `${O}/orders`, {
          body: {
            orderType: "TAKEAWAY",
            customerName: "Pelanggan Kasir",
            items: [{ productId: "{{productId}}", quantity: 1, modifierOptionIds: ["{{modifierOptionId}}"] }],
          },
          code: 201,
          test: [
            save("staffOrderId"),
            "pm.test('dicatat atas nama staf', () => pm.expect(pm.response.json().data.createdBy.name).to.eql('Kasir Baru'));",
          ],
        }),
        r("A10. Kasir Terima Tunai", "POST", `${O}/orders/{{staffOrderId}}/payments`, {
          body: { method: "CASH", cashReceived: 25000 },
          code: 201,
          description: "Total 23.100 (Kopi Susu + service 5% + pajak 10%) → kembalian 1.900.",
          test: [
            save("staffPaymentId", "data.payment.id"),
            "pm.test('kembalian 1900', () => pm.expect(Number(pm.response.json().data.payment.changeAmount)).to.eql(1900));",
          ],
        }),
        r("A11. Kasir Refund (403)", "POST", `${O}/payments/{{staffPaymentId}}/refund`, {
          body: { reason: "Coba refund" },
          code: 403,
          description: "Refund khusus MANAGER ke atas.",
        }),
        r("A12. Kasir Buat Order (untuk dibatalkan)", "POST", `${O}/orders`, {
          body: { orderType: "TAKEAWAY", items: [{ productId: "{{productId}}", quantity: 1, modifierOptionIds: ["{{modifierOptionId}}"] }] },
          code: 201,
          test: [save("staffCancelOrderId")],
        }),
        r("A13. Kasir Batalkan Order PLACED", "POST", `${O}/orders/{{staffCancelOrderId}}/cancel`, {
          body: { reason: "Salah input" },
          description: "Kasir boleh membatalkan order yang belum dimasak.",
        }),
        r("A14. Kasir Lihat Tiket Dapur", "GET", `${O}/kitchen/tickets`, {
          description: "Semua staf boleh melihat (kasir mengecek pesanan yang siap).",
          test: [
            "const t = pm.response.json().data.find(x => x.order.id === pm.collectionVariables.get('staffOrderId'));",
            "pm.test('tiket order kasir ada', () => pm.expect(!!t).to.eql(true));",
            "if (t) pm.collectionVariables.set('staffTicketId', t.id);",
          ],
        }),
        r("A15. Kasir Ubah Tiket Dapur (403)", "PATCH", `${O}/kitchen/tickets/{{staffTicketId}}`, {
          body: { status: "IN_PROGRESS" },
          code: 403,
        }),

        // B. Ganti role
        login("B1. Login Owner Lagi", "ownerEmail", "ownerPassword"),
        r("B2. Ubah Role Staf → KITCHEN_STAFF", "PATCH", `${O}/members/{{newStaffMemberId}}`, {
          body: { role: "KITCHEN_STAFF" },
          test: ["pm.test('KITCHEN_STAFF', () => pm.expect(pm.response.json().data.role).to.eql('KITCHEN_STAFF'));"],
        }),

        // C. Dapur
        login("C1. Login Staf (Dapur)", "newStaffEmail", "staffPassword"),
        r("C2. Dapur Buat Order (403)", "POST", `${O}/orders`, {
          body: { orderType: "TAKEAWAY", items: [{ productId: "{{productId}}", quantity: 1, modifierOptionIds: ["{{modifierOptionId}}"] }] },
          code: 403,
        }),
        r("C3. Dapur Mulai Masak", "PATCH", `${O}/kitchen/tickets/{{staffTicketId}}`, {
          body: { status: "IN_PROGRESS" },
          test: ["pm.test('IN_PROGRESS', () => pm.expect(pm.response.json().data.status).to.eql('IN_PROGRESS'));"],
        }),
        r("C4. Dapur Selesai Masak", "PATCH", `${O}/kitchen/tickets/{{staffTicketId}}`, {
          body: { status: "READY" },
          test: ["pm.test('READY', () => pm.expect(pm.response.json().data.status).to.eql('READY'));"],
        }),
        r("C5. Order Selesai (COMPLETED)", "PATCH", `${O}/orders/{{staffOrderId}}/status`, {
          body: { status: "COMPLETED" },
          description: "Takeaway boleh langsung READY → COMPLETED. Sudah dibayar di A10.",
          test: ["pm.test('COMPLETED', () => pm.expect(pm.response.json().data.status).to.eql('COMPLETED'));"],
        }),

        // D. Cabut akses
        login("D1. Login Owner Lagi", "ownerEmail", "ownerPassword"),
        r("D2. Hapus Staf dari Outlet", "DELETE", `${O}/members/{{newStaffMemberId}}`, { code: 204 }),
        login("D3. Login Staf - Akun Masih Ada", "newStaffEmail", "staffPassword"),
        r("D4. Staf Buka Outlet (404)", "GET", O, {
          code: 404,
          description: "Akses dicek setiap request: begitu dihapus, outlet langsung tidak bisa dibuka.",
        }),
        login("D5. Login Owner Lagi", "ownerEmail", "ownerPassword"),
      ],
    },
    {
      name: "21. Bayar Online Order QR (Sandbox)",
      description: [
        "Pelanggan membayar sendiri order QR lewat Midtrans (P5c). Syarat: paket BASIC/PRO (folder 15 atau 17), sesi owner aktif.",
        "A. Bayar online: buat order → Bayar Online → buka `onlineRedirectUrl` di browser & bayar → Cek Status → PAID.",
        "   Kartu sandbox: 4811 1111 1111 1114, CVV 123, masa berlaku mendatang, OTP 112233. Atau pilih GoPay/QRIS lalu pakai simulator.midtrans.com.",
        "B. Pelanggan membuka checkout online tapi akhirnya bayar di kasir → checkout online ditutup.",
        "C. (Opsional, di akhir) paket diturunkan ke FREE → bayar online ditolak 403.",
      ].join("\n"),
      item: [
        // A. Bayar online sampai lunas
        r("A1. Public - Buat Order QR", "POST", "/api/v1/public/tables/{{qrToken}}/orders", {
          body: { customerName: "Pelanggan Online", items: [{ productId: "{{productId}}", quantity: 1, modifierOptionIds: ["{{modifierOptionId}}"] }] },
          code: 201,
          description: "Total 23.100 (Kopi Susu + service 5% + pajak 10%).",
          test: [save("onlineOrderId")],
        }),
        r("A2. Public - Bayar Online", "POST", "/api/v1/public/tables/{{qrToken}}/orders/{{onlineOrderId}}/pay", {
          code: 201,
          description: "Membuat checkout Snap (berlaku 15 menit). Buka `onlineRedirectUrl` di browser untuk membayar.",
          test: [
            save("onlinePaymentId", "data.paymentId"),
            save("onlineRedirectUrl", "data.redirectUrl"),
            "pm.test('checkout baru', () => pm.expect(pm.response.json().data.reused).to.eql(false));",
            "console.log('Buka & bayar di browser:', pm.response.json().data.redirectUrl);",
          ],
        }),
        r("A3. Public - Bayar Online Lagi (dipakai ulang)", "POST", "/api/v1/public/tables/{{qrToken}}/orders/{{onlineOrderId}}/pay", {
          description: "Popup ditutup lalu 'Bayar' ditekan lagi → checkout yang sama, tidak membuat transaksi baru.",
          test: [
            "const d = pm.response.json().data;",
            "pm.test('dipakai ulang', () => pm.expect(d.reused).to.eql(true));",
            "pm.test('paymentId sama', () => pm.expect(d.paymentId).to.eql(pm.collectionVariables.get('onlinePaymentId')));",
          ],
        }),
        r("A4. Public - Cek Status Pembayaran", "GET", "/api/v1/public/tables/{{qrToken}}/orders/{{onlineOrderId}}/payment", {
          description: "Jalankan SETELAH membayar di browser. Masih PENDING → backend cek ke Midtrans; ulangi bila perlu.",
          test: [
            "const d = pm.response.json().data;",
            "console.log('payment:', d.payment && d.payment.status, d.payment && d.payment.method, '| order:', d.order.status);",
            "pm.test('PAID', () => pm.expect(d.payment.status).to.eql('PAID'));",
            "pm.test('order PLACED', () => pm.expect(d.order.status).to.eql('PLACED'));",
          ],
        }),
        r("A5. Kasir - Detail Order", "GET", `${O}/orders/{{onlineOrderId}}`, {
          description: "Kasir melihat order sudah lunas lewat Midtrans (provider: midtrans).",
          test: [
            "const pay = pm.response.json().data.payments.find(p => p.status === 'PAID');",
            "pm.test('lunas via midtrans', () => pm.expect(pay.provider).to.eql('midtrans'));",
          ],
        }),
        r("A6. Dapur - Tiket Order Online Masuk", "GET", `${O}/kitchen/tickets`, {
          test: [
            "const t = pm.response.json().data.find(x => x.order.id === pm.collectionVariables.get('onlineOrderId'));",
            "pm.test('tiket ada', () => pm.expect(!!t).to.eql(true));",
          ],
        }),
        r("A7. Kasir - Refund Pembayaran Online (409)", "POST", `${O}/payments/{{onlinePaymentId}}/refund`, {
          body: { reason: "Coba refund" },
          code: 409,
          description: "Pembayaran online di-refund lewat dashboard Midtrans, bukan dari kasir.",
          test: [errCode("payment_not_refundable")],
        }),
        r("A8. Public - Bayar Lagi Setelah Lunas (409)", "POST", "/api/v1/public/tables/{{qrToken}}/orders/{{onlineOrderId}}/pay", {
          code: 409,
          test: [errCode("order_not_payable")],
        }),

        // B. Akhirnya bayar di kasir
        r("B1. Public - Buat Order QR Kedua", "POST", "/api/v1/public/tables/{{qrToken}}/orders", {
          body: { items: [{ productId: "{{productId}}", quantity: 1, modifierOptionIds: ["{{modifierOptionId}}"] }] },
          code: 201,
          test: [save("onlineOrder2Id")],
        }),
        r("B2. Public - Buka Checkout Online", "POST", "/api/v1/public/tables/{{qrToken}}/orders/{{onlineOrder2Id}}/pay", {
          code: 201,
          description: "JANGAN dibayar. Pelanggan berubah pikiran dan datang ke kasir.",
          test: [save("onlinePayment2Id", "data.paymentId")],
        }),
        r("B3. Kasir - Terima Tunai", "POST", `${O}/orders/{{onlineOrder2Id}}/payments`, {
          body: { method: "CASH", cashReceived: 25000 },
          code: 201,
          description: "Checkout online yang menggantung otomatis ditutup & dibatalkan di Midtrans.",
        }),
        r("B4. Public - Status Order Kedua", "GET", "/api/v1/public/tables/{{qrToken}}/orders/{{onlineOrder2Id}}/payment", {
          test: [
            "const d = pm.response.json().data;",
            "pm.test('checkout online CANCELLED', () => pm.expect(d.payment.status).to.eql('CANCELLED'));",
            "pm.test('order PLACED', () => pm.expect(d.order.status).to.eql('PLACED'));",
          ],
        }),

        // C. Paket FREE
        login("C1. Login Super Admin", "superAdminEmail", "superAdminPassword"),
        r("C2. Turunkan Paket ke FREE", "POST", "/api/v1/admin/businesses/{{businessId}}/subscription", {
          body: { mode: "COMPLIMENTARY", planCode: "FREE", interval: "MONTHLY", reason: "Uji fitur paket FREE" },
          code: 201,
          description: "Hanya untuk uji. Jalankan ulang folder 15/17 untuk kembali ke paket berbayar.",
        }),
        r("C3. Public - Buat Order QR Ketiga", "POST", "/api/v1/public/tables/{{qrToken}}/orders", {
          body: { items: [{ productId: "{{productId}}", quantity: 1, modifierOptionIds: ["{{modifierOptionId}}"] }] },
          code: 201,
          test: [save("onlineOrder3Id")],
        }),
        r("C4. Public - Bayar Online di Paket FREE (403)", "POST", "/api/v1/public/tables/{{qrToken}}/orders/{{onlineOrder3Id}}/pay", {
          code: 403,
          description: "Frontend menampilkan 'Bayar di kasir'.",
          test: [errCode("plan_feature_unavailable")],
        }),
        login("C5. Login Owner Lagi", "ownerEmail", "ownerPassword"),
      ],
    },
    {
      name: "22. Saldo Outlet",
      description: [
        "Saldo outlet dari pembayaran online (P7). Tunai tidak masuk saldo.",
        "Jalankan setelah folder 21 bagian A (order online sudah PAID), sesi owner aktif.",
        "Agar settlement langsung cair saat uji lokal: BALANCE_HOLD_DAYS=0 di .env server (default 2 hari).",
      ].join("\n"),
      item: [
        r("1. Lihat Saldo", "GET", `${O}/balance`, {
          description: "Pembayaran online yang baru lunas masuk ke pendingBalance (belum bisa ditarik).",
          test: [
            "const d = pm.response.json().data;",
            "console.log('available:', d.availableBalance, '| pending:', d.pendingBalance, '| utang refund:', d.outstandingRefund, '| cair berikutnya:', d.nextSettlementAt);",
            "pm.test('ada field saldo', () => pm.expect(typeof d.availableBalance).to.eql('string'));",
          ],
        }),
        r("2. Riwayat Transaksi Saldo", "GET", `${O}/balance/transactions`, {
          description: "Mutasi saldo, terbaru dulu. Order folder 21 A tercatat sebagai PAYMENT_CREDIT.",
          test: [
            "const e = pm.response.json().data.find(x => x.paymentId === pm.collectionVariables.get('onlinePaymentId'));",
            "pm.test('kredit order online tercatat', () => pm.expect(e && e.type).to.eql('PAYMENT_CREDIT'));",
          ],
        }),
        r("3. Filter Hanya Kredit", "GET", `${O}/balance/transactions?type=PAYMENT_CREDIT&page=1&pageSize=5`, {
          test: [
            "pm.test('semua PAYMENT_CREDIT', () => pm.expect(pm.response.json().data.every(x => x.type === 'PAYMENT_CREDIT')).to.eql(true));",
          ],
        }),
        r("4. Filter Tidak Valid (400)", "GET", `${O}/balance/transactions?type=NGAWUR`, {
          code: 400,
          test: [errCode("validation_failed")],
        }),
        r("5. Owner Jalankan Settlement (403)", "POST", "/api/v1/admin/balances/settle", {
          code: 403,
          description: "Hanya super admin.",
        }),
        login("6. Login Super Admin", "superAdminEmail", "superAdminPassword"),
        r("7. Jalankan Settlement Sekarang", "POST", "/api/v1/admin/balances/settle", {
          description: "Sama dengan job terjadwal: memindah kredit yang masa tahannya habis ke saldo tersedia.",
          test: ["console.log('settled:', pm.response.json().data.settled, '| utang dilunasi:', pm.response.json().data.debited);"],
        }),
        login("8. Login Owner Lagi", "ownerEmail", "ownerPassword"),
        r("9. Lihat Saldo Setelah Settlement", "GET", `${O}/balance`, {
          description: "Dengan BALANCE_HOLD_DAYS=0: pending pindah ke available.",
          test: [
            "const d = pm.response.json().data;",
            "console.log('available:', d.availableBalance, '| pending:', d.pendingBalance);",
            "pm.test('pending sudah cair', () => pm.expect(d.pendingBalance).to.eql('0'));",
          ],
        }),
        r("10. Kredit Sudah COMPLETED", "GET", `${O}/balance/transactions?type=PAYMENT_CREDIT`, {
          test: [
            "const e = pm.response.json().data.find(x => x.paymentId === pm.collectionVariables.get('onlinePaymentId'));",
            "pm.test('COMPLETED', () => pm.expect(e && e.status).to.eql('COMPLETED'));",
          ],
        }),
      ],
    },
    {
      name: "23. Rekening & Penarikan Dana",
      description: [
        "Rekening pencairan & penarikan dana manual (P8). Jalankan manual satu per satu setelah folder 22, sesi owner aktif.",
        "Setiap 'Kirim Kode' mengirim OTP 6 digit ke email owner: salin ke variable `otpCode` (Current value), lalu jalankan request bertanda (pakai kode).",
        "Kode berlaku 10 menit, salah 5x hangus, minta kode baru minimal 60 detik sekali.",
        "Saldo dari folder 21-22 hanya Rp23.100 → untuk uji lokal set WITHDRAWAL_MIN_AMOUNT=10000 di .env server (B5 menarik 10.000, fee 5.000).",
      ].join("\n"),
      item: [
        // A. Rekening
        r("A1. Kirim Kode - Rekening", "POST", "/api/v1/auth/otp", {
          body: { purpose: "BANK_ACCOUNT" },
          code: 204,
          description: "Buka email owner, salin kode 6 digit ke variable `otpCode`.",
        }),
        r("A2. Simpan Rekening - Kode Salah (400)", "PUT", `${O}/bank-account`, {
          body: { bankName: "BCA", accountName: "Budi Santoso", accountNumber: "1234567890", otpCode: "000000" },
          code: 400,
          description: "Salah tebak dihitung: sisa percobaan berkurang (maks. 5).",
          test: [errCode("otp_invalid"), "console.log('sisa percobaan:', pm.response.json().error.fields && pm.response.json().error.fields.remainingAttempts);"],
        }),
        r("A3. Simpan Rekening (pakai kode)", "PUT", `${O}/bank-account`, {
          body: { bankName: "BCA", accountName: "Budi Santoso", accountNumber: "1234-5678-90", otpCode: "{{otpCode}}" },
          description: "Rekening baru menunggu verifikasi super admin. Owner mendapat email 'Rekening pencairan diubah'.",
          test: [
            save("bankAccountId"),
            "const d = pm.response.json().data;",
            "pm.test('menunggu verifikasi', () => pm.expect(d.status).to.eql('PENDING_VERIFICATION'));",
            "pm.test('nomor ter-mask', () => pm.expect(d.accountNumberMasked).to.eql('******7890'));",
          ],
        }),
        r("A4. Simpan Lagi dengan Kode yang Sama (400)", "PUT", `${O}/bank-account`, {
          body: { bankName: "BCA", accountName: "Budi Santoso", accountNumber: "1234567890", otpCode: "{{otpCode}}" },
          code: 400,
          description: "Kode hanya bisa dipakai sekali.",
          test: [errCode("otp_invalid")],
        }),
        r("A5. Lihat Rekening", "GET", `${O}/bank-account`, {
          test: ["pm.test('ter-mask', () => pm.expect(pm.response.json().data.accountNumberMasked).to.eql('******7890'));"],
        }),
        login("A6. Login Super Admin", "superAdminEmail", "superAdminPassword"),
        r("A7. Antrean Verifikasi Rekening", "GET", "/api/v1/admin/bank-accounts?status=PENDING_VERIFICATION", {
          description: "Super admin melihat nomor lengkap untuk dicek (mis. lewat cek rekening di m-banking).",
          test: [
            "const a = pm.response.json().data.find(x => x.id === pm.collectionVariables.get('bankAccountId'));",
            "pm.test('nomor lengkap', () => pm.expect(a && a.accountNumber).to.eql('1234567890'));",
          ],
        }),
        r("A8. Verifikasi Rekening", "POST", "/api/v1/admin/bank-accounts/{{bankAccountId}}/verify", {
          test: ["pm.test('VERIFIED', () => pm.expect(pm.response.json().data.status).to.eql('VERIFIED'));"],
        }),
        r("A9. Verifikasi Lagi (409)", "POST", "/api/v1/admin/bank-accounts/{{bankAccountId}}/verify", {
          code: 409,
          test: [errCode("invalid_status")],
        }),
        login("A10. Login Owner Lagi", "ownerEmail", "ownerPassword"),

        // B. Penarikan
        r("B1. Lihat Saldo", "GET", `${O}/balance`, {
          test: ["console.log('available:', pm.response.json().data.availableBalance);"],
        }),
        r("B2. Kirim Kode - Penarikan", "POST", "/api/v1/auth/otp", {
          body: { purpose: "WITHDRAWAL" },
          code: 204,
          description: "Salin kode baru dari email ke variable `otpCode`.",
        }),
        r("B3. Tarik di Bawah Minimal (400)", "POST", `${O}/withdrawals`, {
          body: { amount: 1000, otpCode: "{{otpCode}}" },
          code: 400,
          description: "Ditolak sebelum kode dicek, jadi kode tidak terpakai.",
          test: [errCode("amount_too_small")],
        }),
        r("B4. Tarik Melebihi Saldo (409, pakai kode)", "POST", `${O}/withdrawals`, {
          body: { amount: 999999999, otpCode: "{{otpCode}}" },
          code: 409,
          description: "Gagal → kode belum terpakai, bisa dipakai lagi di B5.",
          test: [errCode("insufficient_balance")],
        }),
        r("B5. Ajukan Penarikan (pakai kode)", "POST", `${O}/withdrawals`, {
          body: { amount: 10000, otpCode: "{{otpCode}}" },
          code: 201,
          description: "Saldo available langsung dikurangi (ditahan selama diproses). Owner mendapat email 'Penarikan dana diajukan'.",
          test: [
            save("withdrawalId"),
            "const d = pm.response.json().data;",
            "console.log('jumlah:', d.amount, '| fee:', d.adminFee, '| diterima:', d.netAmount);",
            "pm.test('PENDING', () => pm.expect(d.status).to.eql('PENDING'));",
          ],
        }),
        r("B6. Riwayat Penarikan (owner)", "GET", `${O}/withdrawals`, {
          test: ["pm.test('ada', () => pm.expect(pm.response.json().data[0].id).to.eql(pm.collectionVariables.get('withdrawalId')));"],
        }),
        login("B7. Login Super Admin", "superAdminEmail", "superAdminPassword"),
        r("B8. Antrean Penarikan", "GET", "/api/v1/admin/withdrawals?status=PENDING", {
          description: "Nomor rekening lengkap tampil untuk transfer manual.",
          test: [
            "const w = pm.response.json().data.find(x => x.id === pm.collectionVariables.get('withdrawalId'));",
            "pm.test('ada di antrean', () => pm.expect(!!w).to.eql(true));",
            "console.log('transfer', w && w.netAmount, 'ke', w && w.bankAccount.bankName, w && w.bankAccount.accountNumber);",
          ],
        }),
        r("B9. Proses (ajukan ke Midtrans)", "POST", "/api/v1/admin/withdrawals/{{withdrawalId}}/process", {
          test: ["pm.test('PROCESSING', () => pm.expect(pm.response.json().data.status).to.eql('PROCESSING'));"],
        }),
        r("B10. Tolak Saat Diproses (409)", "POST", "/api/v1/admin/withdrawals/{{withdrawalId}}/reject", {
          body: { reason: "Coba tolak" },
          code: 409,
          description: "Sudah PROCESSING: pakai /fail bila transfer gagal.",
          test: [errCode("invalid_status")],
        }),
        r("B11. Selesai (sudah ditransfer)", "POST", "/api/v1/admin/withdrawals/{{withdrawalId}}/complete", {
          body: { transferReference: "TRF-{{$timestamp}}" },
          description: "Owner mendapat email berisi nomor referensi transfer.",
          test: ["pm.test('COMPLETED', () => pm.expect(pm.response.json().data.status).to.eql('COMPLETED'));"],
        }),
        login("B12. Login Owner Lagi", "ownerEmail", "ownerPassword"),
        r("B13. Riwayat Penarikan - Selesai", "GET", `${O}/withdrawals?status=COMPLETED`, {
          description: "Filter lain: `from`, `to` = rentang waktu pengajuan (mis. from=2026-12-01T00:00:00Z).",
          test: [
            "const w = pm.response.json().data.find(x => x.id === pm.collectionVariables.get('withdrawalId'));",
            "pm.test('COMPLETED + referensi', () => pm.expect(!!(w && w.transferReference)).to.eql(true));",
          ],
        }),
        r("B14. Mutasi Saldo - Penarikan", "GET", `${O}/balance/transactions?type=WITHDRAWAL_DEBIT`, {
          test: [
            "const e = pm.response.json().data.find(x => x.withdrawalId === pm.collectionVariables.get('withdrawalId'));",
            "pm.test('debit COMPLETED', () => pm.expect(e && e.status).to.eql('COMPLETED'));",
          ],
        }),
      ],
    },
    {
      name: "24. Laporan Outlet",
      description:
        "Penjualan dihitung pada tanggal LUNAS menurut zona waktu outlet. from/to = YYYY-MM-DD (inklusif), maks 366 hari. Owner/admin business + MANAGER; kasir & dapur 403.",
      item: [
        login("1. Login Owner", "ownerEmail", "ownerPassword"),
        r("2. Ringkasan Hari Ini", "GET", `${O}/reports/summary`, {
          description: "Omzet, diskon, pajak, service charge, rata-rata per order, refund, order batal, dan per metode bayar (CASHIER/ONLINE).",
          test: [
            "const d = pm.response.json().data;",
            "pm.test('ada ringkasan', () => pm.expect(typeof d.sales.orderCount).to.eql('number'));",
            "console.log('order lunas:', d.sales.orderCount, '| omzet:', d.sales.total, '| refund:', d.refunds.amount);",
          ],
        }),
        r("3. Penjualan per Hari (Desember 2026)", "GET", `${O}/reports/daily?from=2026-12-01&to=2026-12-31`, {
          description: "Setiap tanggal muncul, termasuk yang 0, untuk grafik.",
          test: ["pm.test('31 hari', () => pm.expect(pm.response.json().data.days.length).to.eql(31));"],
        }),
        r("4. Produk Terlaris", "GET", `${O}/reports/top-products?from=2026-12-01&to=2026-12-31&limit=5`, {
          description: "Per produk (varian digabung), urut jumlah terjual. sales = harga item x jumlah, sebelum diskon/pajak order.",
          test: ["pm.test('maks 5 produk', () => pm.expect(pm.response.json().data.products.length <= 5).to.eql(true));"],
        }),
        r("5. Rentang Terbalik (400)", "GET", `${O}/reports/summary?from=2026-12-05&to=2026-12-01`, {
          code: 400,
          test: [errCode("validation_failed")],
        }),
        login("6. Login Super Admin", "superAdminEmail", "superAdminPassword"),
        r("7. Aktifkan Paket PRO (laporan lanjutan)", "POST", "/api/v1/admin/businesses/{{businessId}}/subscription", {
          body: { mode: "COMPLIMENTARY", planCode: "PRO", interval: "MONTHLY", reason: "Uji laporan lanjutan" },
          code: 201,
          description: "Laporan lanjutan (jam ramai, kategori, CSV, antar outlet) hanya untuk fitur advancedReports (Pro).",
        }),
        login("8. Login Owner Lagi", "ownerEmail", "ownerPassword"),
        r("9. Jam Ramai (Pro)", "GET", `${O}/reports/hourly?from=2026-12-01&to=2026-12-31`, {
          description: "24 baris, jam 0-23 menurut zona waktu outlet.",
          test: ["pm.test('24 jam', () => pm.expect(pm.response.json().data.hours.length).to.eql(24));"],
        }),
        r("10. Penjualan per Kategori (Pro)", "GET", `${O}/reports/categories?from=2026-12-01&to=2026-12-31`, {
          description: "Kategori produk saat ini; produk tanpa kategori = 'Tanpa kategori'.",
          test: ["pm.test('ada daftar kategori', () => pm.expect(Array.isArray(pm.response.json().data.categories)).to.eql(true));"],
        }),
        r("11. Ekspor CSV (Pro)", "GET", `${O}/reports/orders.csv?from=2026-12-01&to=2026-12-31`, {
          description: "Unduh lewat Send and Download. UTF-8 dengan BOM agar terbaca Excel.",
          test: ["pm.test('text/csv', () => pm.expect(pm.response.headers.get('Content-Type')).to.include('text/csv'));"],
        }),
        r("12. Perbandingan Antar Outlet (Pro)", "GET", `${B}/reports/outlets?from=2026-12-01&to=2026-12-31`, {
          description: "Owner/admin business. Rentang tanggal dibaca menurut zona waktu masing-masing outlet.",
          test: ["pm.test('ada daftar outlet', () => pm.expect(pm.response.json().data.outlets.length > 0).to.eql(true));"],
        }),
      ],
    },
    {
      name: "25. Panel Super Admin",
      description:
        "Ringkasan Qrave, daftar & detail business, suspend business, antrean pembayaran yang perlu di-refund manual, dan audit log. Hanya SUPER_ADMIN.",
      item: [
        login("1. Login Owner", "ownerEmail", "ownerPassword"),
        r("2. Owner Buka Dashboard (403)", "GET", "/api/v1/admin/dashboard", { code: 403 }),
        login("3. Login Super Admin", "superAdminEmail", "superAdminPassword"),
        r("4. Dashboard", "GET", "/api/v1/admin/dashboard", {
          description: "Jumlah business, langganan per paket, pendapatan langganan & transaksi online 12 bulan (WIB), dan pekerjaan tertunda.",
          test: [
            "const d = pm.response.json().data;",
            "pm.test('12 bulan', () => pm.expect(d.months.length).to.eql(12));",
            "console.log('business:', d.businesses.total, '| perlu refund:', d.pending.needsRefund, '| rekening:', d.pending.bankAccountsToVerify, '| penarikan:', d.pending.withdrawalsToProcess);",
          ],
        }),
        r("5. Daftar Business (cari)", "GET", "/api/v1/admin/businesses?search={{ownerEmail}}", {
          description: "search = nama, slug, atau email pemilik. Filter lain: plan, subscriptionStatus (ACTIVE/PAST_DUE), active.",
          test: ["pm.test('ketemu', () => pm.expect(pm.response.json().data.length > 0).to.eql(true));"],
        }),
        r("6. Detail Business", "GET", "/api/v1/admin/businesses/{{businessId}}", {
          description: "Anggota, outlet, 20 langganan terakhir (dengan pembayarannya), dan paket yang sedang berlaku.",
          test: ["pm.test('ada entitlement', () => pm.expect(typeof pm.response.json().data.entitlement.plan.code).to.eql('string'));"],
        }),
        r("7. Suspend Business", "POST", "/api/v1/admin/businesses/{{businessId}}/suspend", {
          body: { reason: "Uji coba suspend dari Postman" },
          description:
            "Penyalahgunaan / tunggakan. Anggota business mendapat 403 business_suspended, menu & order QR 404, layar realtime menerima business:suspended. Alasan hanya internal; owner menerima email tanpa alasan. Data & saldo tidak berubah.",
          test: [
            "const d = pm.response.json().data;",
            "pm.test('nonaktif + alasan', () => pm.expect([d.active, d.suspendReason]).to.eql([false, 'Uji coba suspend dari Postman']));",
          ],
        }),
        r("8. Suspend Lagi (409)", "POST", "/api/v1/admin/businesses/{{businessId}}/suspend", {
          body: { reason: "Uji coba suspend dari Postman" },
          code: 409,
          test: [errCode("business_already_suspended")],
        }),
        login("9. Login Owner", "ownerEmail", "ownerPassword"),
        r("10. Owner Buka Business (403)", "GET", B, {
          code: 403,
          description: "Frontend menampilkan halaman \"usaha dinonaktifkan, hubungi dukungan\".",
          test: [errCode("business_suspended")],
        }),
        r("11. Daftar Business Saya (ditandai suspended)", "GET", "/api/v1/businesses", {
          description: "Business yang disuspend tetap muncul dengan suspended: true (tanpa alasan).",
          test: [
            "const b = pm.response.json().data.find(x => x.id === pm.collectionVariables.get('businessId'));",
            "pm.test('suspended', () => pm.expect(b.suspended).to.eql(true));",
          ],
        }),
        login("12. Login Super Admin Lagi", "superAdminEmail", "superAdminPassword"),
        r("13. Aktifkan Kembali Business", "POST", "/api/v1/admin/businesses/{{businessId}}/unsuspend", {
          body: { reason: "Selesai uji coba" },
          description: "Body opsional. Akses pulih seketika; owner menerima email \"aktif kembali\".",
          test: ["pm.test('aktif', () => pm.expect(pm.response.json().data.active).to.eql(true));"],
        }),
        r("14. Antrean Perlu Refund", "GET", "/api/v1/admin/payments/needs-refund", {
          description:
            "Pembayaran online yang masuk setelah order lunas di kasir / batal. Refund lewat dashboard gateway, lalu tandai selesai. status=resolved untuk yang sudah.",
          test: ["pm.test('daftar', () => pm.expect(Array.isArray(pm.response.json().data)).to.eql(true));"],
        }),
        r("15. Tandai Sudah Direfund - Bukan Antrean (404)", "POST", "/api/v1/admin/payments/00000000-0000-0000-0000-000000000000/mark-refunded", {
          body: { reference: "RFD-123" },
          code: 404,
          description: "Untuk kasus sungguhan: ganti id dengan id dari request 14.",
          test: [errCode("payment_not_found")],
        }),
        r("16. Audit Log - Pembayaran", "GET", "/api/v1/admin/audit-logs?action=payment.&pageSize=20", {
          description: "Terbaru dulu. Filter: businessId, outletId, userId, entity, entityId, action (awalan), actorType, from, to.",
          test: ["pm.test('semua aksi payment.', () => pm.expect(pm.response.json().data.every(l => l.action.indexOf('payment.') === 0)).to.eql(true));"],
        }),
      ],
    },
    {
      name: "26. Menu Habis & Refund Tunai",
      description:
        "Tanda habis berlaku sampai akhir hari (zona waktu outlet). Refund tunai = uang dari laci kasir untuk item yang batal setelah lunas; pembayaran asli tetap PAID. Hanya MANAGER ke atas.",
      item: [
        login("1. Login Owner", "ownerEmail", "ownerPassword"),
        r("2. Tandai Kopi Susu Habis", "PUT", `${O}/products/{{productId}}/sold-out`, {
          body: { soldOut: true },
          description: "Kasir, dapur, dan manager boleh. Menu QR menampilkan soldOut: true.",
          test: ["pm.test('habis', () => pm.expect(pm.response.json().data.soldOut).to.eql(true));"],
        }),
        r("3. Pesan Menu Habis (400)", "POST", `${O}/orders`, {
          body: { orderType: "TAKEAWAY", items: [{ productId: "{{productId}}", quantity: 1, modifierOptionIds: ["{{modifierOptionId}}"] }] },
          code: 400,
          test: [
            errCode("invalid_order_items"),
            "pm.test('sold_out', () => pm.expect(pm.response.json().error.fields['items.0.productId']).to.eql(['sold_out']));",
          ],
        }),
        r("4. Tersedia Lagi", "PUT", `${O}/products/{{productId}}/sold-out`, {
          body: { soldOut: false },
          test: ["pm.test('tersedia', () => pm.expect(pm.response.json().data.soldOut).to.eql(false));"],
        }),
        r("4a. Tandai Varian Latte Habis", "PUT", `${O}/variants/{{variantId}}/sold-out`, {
          body: { soldOut: true },
          description: "Hanya varian ini yang habis; varian lain tetap bisa dipesan. Produk tampil habis bila semua variannya habis.",
          test: ["pm.test('varian habis', () => pm.expect(pm.response.json().data.variantId).to.eql(pm.collectionVariables.get('variantId')));"],
        }),
        r("4b. Pesan Varian Habis (400)", "POST", `${O}/orders`, {
          body: { orderType: "TAKEAWAY", items: [{ productId: "{{variantProductId}}", variantId: "{{variantId}}", quantity: 1 }] },
          code: 400,
          test: ["pm.test('sold_out', () => pm.expect(pm.response.json().error.fields['items.0.variantId']).to.eql(['sold_out']));"],
        }),
        r("4c. Varian Tersedia Lagi", "PUT", `${O}/variants/{{variantId}}/sold-out`, {
          body: { soldOut: false },
          test: ["pm.test('tersedia', () => pm.expect(pm.response.json().data.soldOut).to.eql(false));"],
        }),
        r("5. Buat Order (Kopi Susu + Latte)", "POST", `${O}/orders`, {
          body: {
            orderType: "TAKEAWAY",
            items: [
              { productId: "{{productId}}", quantity: 1, modifierOptionIds: ["{{modifierOptionId}}"] },
              { productId: "{{variantProductId}}", variantId: "{{variantId}}", quantity: 1 },
            ],
          },
          code: 201,
          test: [
            save("soldOutOrderId"),
            "pm.collectionVariables.set('refundItemId', pm.response.json().data.items.find(i => i.variantId).id);",
          ],
        }),
        r("6. Bayar Tunai", "POST", `${O}/orders/{{soldOutOrderId}}/payments`, {
          body: { method: "CASH", cashReceived: 100000 },
          code: 201,
          test: [save("soldOutPaymentId", "data.payment.id")],
        }),
        r("7. Refund Tunai - Latte Habis", "POST", `${O}/orders/{{soldOutOrderId}}/cash-refunds`, {
          body: { reason: "Latte habis", itemIds: ["{{refundItemId}}"] },
          code: 201,
          description: "Nominal = total sebelum - total item tersisa (ikut pajak & service charge). Order tetap jalan.",
          test: [
            "const d = pm.response.json().data;",
            "pm.test('ada nominal refund', () => pm.expect(Number(d.refund.amount) > 0).to.eql(true));",
            "console.log('kembalikan tunai:', d.refund.amount, '| total refund order:', d.order.refundedAmount);",
          ],
        }),
        r("8. Refund Penuh Setelah Refund Tunai (409)", "POST", `${O}/payments/{{soldOutPaymentId}}/refund`, {
          body: { reason: "Refund semua" },
          code: 409,
          description: "Mencegah uang dikembalikan dua kali. Sisa item direfund tunai juga.",
          test: [errCode("order_partially_refunded")],
        }),
        r("9. Refund Tunai Sisanya", "POST", `${O}/orders/{{soldOutOrderId}}/cash-refunds`, {
          body: { reason: "Pelanggan batal" },
          code: 201,
          test: ["pm.test('order CANCELLED', () => pm.expect(pm.response.json().data.order.status).to.eql('CANCELLED'));"],
        }),
        r("10. Order Perlu Ditindaklanjuti", "GET", `${O}/orders?needsAttention=true`, {
          description: "Order berisi item yang ditandai dapur tidak tersedia dan belum direfund/diganti.",
          test: ["pm.test('daftar', () => pm.expect(Array.isArray(pm.response.json().data)).to.eql(true));"],
        }),
      ],
    },
    {
      name: "27. Struk & Slip Dapur",
      description:
        "Backend menyusun data struk (terstruktur + `text` lebar tetap 32/48 karakter). Pencetakan dilakukan aplikasi kasir: cetak browser, atau kirim `text` ke printer thermal (ESC/POS).",
      item: [
        r("1. Lihat Pengaturan Struk", "GET", `${O}/receipt-setting`, {
          description: "Semua staf outlet. Belum diatur → default kertas 58 mm.",
        }),
        r("2. Ubah Pengaturan Struk", "PUT", `${O}/receipt-setting`, {
          body: { header: "Buka 08.00-22.00", footer: "Terima kasih! IG @kopisenja", paperWidth: 58, taxId: null },
          description: "MANAGER ke atas. PUT mengganti semuanya; field yang tidak dikirim kembali ke default. `paperWidth` 58 atau 80.",
          test: ["pm.test('32 karakter', () => pm.expect(pm.response.json().data.charsPerLine).to.eql(32));"],
        }),
        r("2b. Pratinjau Pengaturan Struk", "POST", `${O}/receipt-setting/preview`, {
          body: { header: "Header baru", footer: "Sampai jumpa!", paperWidth: 80, taxId: null },
          description: "MANAGER ke atas. Body sama dengan PUT, tapi tidak disimpan. Tampilkan `data.text` di <pre>. Order-nya contoh; nama outlet dan pajak sungguhan.",
          test: [
            "pm.test('header baru', () => pm.expect(pm.response.json().data.text).to.include('Header baru'));",
            "console.log(pm.response.json().data.text);",
          ],
        }),
        r("3. Cetak Struk Order POS", "POST", `${O}/orders/{{posOrderId}}/receipt`, {
          description: "Kasir ke atas. Order lunas → STRUK (dihitung). Belum dibayar → TAGIHAN. Tampilkan `data.text` di <pre> atau kirim ke printer.",
          test: [
            "const d = pm.response.json().data;",
            "pm.test('struk', () => pm.expect(d.type).to.eql('RECEIPT'));",
            "pm.test('ada teks', () => pm.expect(d.text).to.include('TOTAL'));",
            "console.log(d.text);",
          ],
        }),
        r("4. Cetak Ulang (SALINAN)", "POST", `${O}/orders/{{posOrderId}}/receipt`, {
          description: "Cetakan ke-2 dst. bertanda SALINAN dan dicatat di audit log (`order.receipt-reprint`).",
          test: [
            "const d = pm.response.json().data;",
            "pm.test('salinan', () => pm.expect(d.isCopy).to.eql(true));",
            "pm.test('teks salinan', () => pm.expect(d.text).to.include('SALINAN'));",
          ],
        }),
        r("5. Slip Dapur", "GET", `${O}/orders/{{posOrderId}}/kitchen-slip`, {
          description: "Semua staf outlet. Item tanpa harga, tanpa item yang dihapus/tidak tersedia. Cadangan bila layar dapur mati.",
          test: ["pm.test('slip', () => pm.expect(pm.response.json().data.text).to.include('SLIP DAPUR'));"],
        }),
      ],
    },
    {
      name: "28. Shift Kasir, Open Bill & Diskon",
      description:
        "Shift kasir (modal awal, kas masuk/keluar, tutup dengan hitung uang), tambah item ke order yang belum dibayar (open bill), dan diskon manual oleh manager.",
      item: [
        r("1. Shift Berjalan", "GET", `${O}/shifts/current`, {
          description: "Kasir ke atas. KASIR menghitung buta: selama shift buka, angka sistem (`cash`, `sales`) bernilai null. MANAGER/OWNER melihat semuanya.",
          test: [
            "const d = pm.response.json().data;",
            "pm.test('shift buka', () => pm.expect(d.status).to.eql('OPEN'));",
            "pm.test('owner melihat angka', () => pm.expect(d.blind).to.eql(false));",
          ],
        }),
        r("2. Kas Keluar - Beli Es Batu", "POST", `${O}/shifts/current/movements`, {
          body: { type: "CASH_OUT", amount: 5000, reason: "Beli es batu" },
          code: 201,
          description: "CASH_IN (tambah uang kecil) / CASH_OUT (belanja, setor ke owner). Kas keluar melebihi isi laci → 409 insufficient_drawer_cash.",
        }),
        r("3. Order POS (Open Bill)", "POST", `${O}/orders`, {
          body: {
            orderType: "DINE_IN",
            tableId: "{{tableId}}",
            items: [{ productId: "{{productId}}", quantity: 1, modifierOptionIds: ["{{modifierOptionId}}"] }],
          },
          code: 201,
          test: [save("openBillOrderId"), save("openBillTotal", "data.total")],
        }),
        r("4. Tambah Item ke Order", "POST", `${O}/orders/{{openBillOrderId}}/items`, {
          body: { items: [{ productId: "{{productId}}", quantity: 2, modifierOptionIds: ["{{modifierOptionId}}"], notes: "Pesanan tambahan" }] },
          headers: [{ key: "Idempotency-Key", value: "add-{{openBillOrderId}}" }],
          description: "Kasir ke atas, selama order belum dibayar. Total dihitung ulang; order yang sudah di dapur mendapat tiket BARU berisi item tambahan. Mendukung Idempotency-Key.",
          test: [
            "const d = pm.response.json().data;",
            "pm.test('2 item', () => pm.expect(d.items.length).to.eql(2));",
            "pm.test('total naik', () => pm.expect(Number(d.total) > Number(pm.collectionVariables.get('openBillTotal'))).to.eql(true));",
          ],
        }),
        r("5. Diskon 10%", "PUT", `${O}/orders/{{openBillOrderId}}/discount`, {
          body: { type: "PERCENT", value: 10, reason: "Pelanggan tetap" },
          description: "MANAGER ke atas, order belum dibayar. PERCENT ikut menyesuaikan bila item berubah; AMOUNT tetap. Pajak & service dihitung dari subtotal - diskon.",
          test: [
            "const d = pm.response.json().data;",
            "pm.test('persen', () => pm.expect(d.discountType).to.eql('PERCENT'));",
            "pm.test('diskon 10%', () => pm.expect(Number(d.discountAmount)).to.eql(Math.round(Number(d.subtotal) * 0.1)));",
          ],
        }),
        r("6. Ganti Diskon Nominal 5.000", "PUT", `${O}/orders/{{openBillOrderId}}/discount`, {
          body: { type: "AMOUNT", value: 5000, reason: "Promo pembukaan" },
          test: ["pm.test('5000', () => pm.expect(pm.response.json().data.discountAmount).to.eql('5000'));"],
        }),
        r("7. Bayar Tunai", "POST", `${O}/orders/{{openBillOrderId}}/payments`, {
          body: { method: "CASH", cashReceived: 500000 },
          code: 201,
        }),
        r("8. Diskon Setelah Lunas (409)", "PUT", `${O}/orders/{{openBillOrderId}}/discount`, {
          body: { type: "PERCENT", value: 5, reason: "Telat" },
          code: 409,
          test: [errCode("order_already_paid")],
        }),
        r("9. Tutup Shift", "POST", `${O}/shifts/current/close`, {
          body: { countedCash: 500000, notes: "Tutup malam" },
          description: "Kasir ke atas. Isi uang hasil hitung laci. Selisih = hitung - sistem (minus = kurang).",
          test: [
            "const d = pm.response.json().data;",
            "pm.test('CLOSED', () => pm.expect(d.status).to.eql('CLOSED'));",
            "pm.test('selisih', () => pm.expect(Number(d.difference)).to.eql(Number(d.countedCash) - Number(d.cash.expectedCash)));",
            "console.log('sistem', d.cash.expectedCash, '| hitung', d.countedCash, '| selisih', d.difference);",
          ],
        }),
        r("10. Kas Keluar Tanpa Shift (409)", "POST", `${O}/shifts/current/movements`, {
          body: { type: "CASH_OUT", amount: 1000, reason: "Coba" },
          code: 409,
          test: [errCode("shift_not_open")],
        }),
        r("11. Riwayat Shift", "GET", `${O}/shifts`, {
          description: "MANAGER ke atas. Filter: status, from, to (openedAt).",
          test: ["pm.test('ada', () => pm.expect(pm.response.json().data.length > 0).to.eql(true));"],
        }),
        r("12. Detail Shift", "GET", `${O}/shifts/{{shiftId}}`, {
          description: "MANAGER ke atas. Penjualan per metode, kas masuk/keluar, refund, sistem vs hitung.",
          test: ["pm.test('per metode', () => pm.expect(Array.isArray(pm.response.json().data.sales.byMethod)).to.eql(true));"],
        }),
      ],
    },
    {
      name: "29. Tutup Usaha & Hapus Akun",
      description:
        "Tutup business permanen (OWNER, kode OTP) memakai business uji terpisah, supaya data utama tidak ikut tertutup. Hapus akun sungguhan tidak dijalankan di sini karena akun owner akan terkunci 30 hari; alurnya diuji otomatis di tests/account-deletion.test.ts. Salin kode dari email ke variable `otpCode` sebelum request bertanda (pakai kode).",
      item: [
        login("1. Login Owner", "ownerEmail", "ownerPassword"),
        r("2. Buat Usaha Uji", "POST", "/api/v1/businesses", {
          body: { name: "Usaha Uji Tutup" },
          code: 201,
          test: [save("closeBusinessId")],
        }),
        r("3. Cek Syarat Tutup", "GET", "/api/v1/businesses/{{closeBusinessId}}/close-check", {
          description:
            "OWNER. Penghalang: saldo outlet belum 0 (tersedia/tertahan), penarikan berjalan, shift kasir terbuka, pembayaran online menunggu.",
          test: ["pm.test('bisa ditutup', () => pm.expect(pm.response.json().data.closable).to.eql(true));"],
        }),
        r("4. Tutup - Nama Tidak Cocok (400)", "POST", "/api/v1/businesses/{{closeBusinessId}}/close", {
          body: { confirmName: "Usaha Lain", otpCode: "000000" },
          code: 400,
          test: ["pm.test('mismatch', () => pm.expect(pm.response.json().error.fields.confirmName).to.eql(['mismatch']));"],
        }),
        r("5. Kirim Kode - Tutup Usaha", "POST", "/api/v1/auth/otp", {
          body: { purpose: "BUSINESS_CLOSE" },
          code: 204,
          description: "Buka email owner, salin kode 6 digit ke variable `otpCode`.",
        }),
        r("6. Tutup Usaha (pakai kode)", "POST", "/api/v1/businesses/{{closeBusinessId}}/close", {
          body: { confirmName: "Usaha Uji Tutup", otpCode: "{{otpCode}}" },
          description:
            "Permanen. Business tidak bisa diakses lagi (404), langganan dibatalkan, layar realtime menerima business:closed. Riwayat transaksi tetap disimpan.",
          test: ["pm.test('ditutup', () => pm.expect(pm.response.json().data.active).to.eql(false));"],
        }),
        r("7. Buka Usaha yang Ditutup (404)", "GET", "/api/v1/businesses/{{closeBusinessId}}", { code: 404 }),
        r("8. Hapus Akun - Masih Punya Usaha (409)", "POST", "/api/v1/auth/me/deletion", {
          body: { otpCode: "000000" },
          code: 409,
          description:
            "Alur sebenarnya: POST /auth/otp { purpose: ACCOUNT_DELETION } → POST /auth/me/deletion { otpCode } → 202, akun terkunci dan dihapus 30 hari lagi. Login kembali sebelum itu = batal. Owner harus menutup semua usahanya dulu.",
          test: [
            errCode("account_has_business"),
            "pm.test('daftar usaha', () => pm.expect(pm.response.json().error.fields.businesses.length > 0).to.eql(true));",
          ],
        }),
      ],
    },
    {
      name: "30. Webhook Piti",
      description: [
        "Endpoint yang dipanggil Piti. Daftarkan URL publik di dashboard Piti → Webhook: https://<domain>/api/v1/webhooks/piti",
        "Signature: header LayerbeatPay-Signature t=<unix>,v1=HMAC-SHA256(whsec, t + '.' + rawBody), toleransi 5 menit.",
        "Isi variable `pitiWebhookSecret` (Current value saja, jangan di-share) = PITI_WEBHOOK_SECRET di server. Server tanpa PITI_SECRET_KEY atau PITI_WEBHOOK_SECRET menjawab 503.",
      ].join("\n"),
      item: [
        r("Tanpa Signature (401)", "POST", "/api/v1/webhooks/piti", {
          body: { id: "evt_postman_test", type: "webhook.test", data: {} },
          code: 401,
          test: [errCode("invalid_signature")],
        }),
        r("Event webhook.test (signature benar)", "POST", "/api/v1/webhooks/piti", {
          pre: [
            "const secret = pm.collectionVariables.get('pitiWebhookSecret');",
            "if (!secret) console.warn('pitiWebhookSecret kosong: request ini akan 401.');",
            "const t = Math.floor(Date.now() / 1000);",
            "const body = JSON.stringify({ id: 'evt_postman_test', type: 'webhook.test', data: {} }, null, 2);",
            "const sig = CryptoJS.HmacSHA256(t + '.' + body, secret || '').toString(CryptoJS.enc.Hex);",
            "pm.collectionVariables.set('pitiSignature', 't=' + t + ',v1=' + sig);",
          ],
          headers: [{ key: "LayerbeatPay-Signature", value: "{{pitiSignature}}" }],
          body: { id: "evt_postman_test", type: "webhook.test", data: {} },
          description:
            "Seperti tombol test di dashboard Piti: event selain payment.*/refund.* diterima (200) dan diabaikan. Untuk payment.* backend TIDAK percaya body: status diambil ulang lewat GET /v1/payments?reference=.",
        }),
        r("Signature Kedaluwarsa (401)", "POST", "/api/v1/webhooks/piti", {
          pre: [
            "const secret = pm.collectionVariables.get('pitiWebhookSecret');",
            "if (!secret) console.warn('pitiWebhookSecret kosong: request ini akan 401.');",
            "const t = Math.floor(Date.now() / 1000) - 600;",
            "const body = JSON.stringify({ id: 'evt_postman_test', type: 'webhook.test', data: {} }, null, 2);",
            "const sig = CryptoJS.HmacSHA256(t + '.' + body, secret || '').toString(CryptoJS.enc.Hex);",
            "pm.collectionVariables.set('pitiSignature', 't=' + t + ',v1=' + sig);",
          ],
          headers: [{ key: "LayerbeatPay-Signature", value: "{{pitiSignature}}" }],
          body: { id: "evt_postman_test", type: "webhook.test", data: {} },
          code: 401,
          description: "Timestamp 10 menit lalu (lebih dari toleransi 5 menit) → ditolak walau signature-nya benar. Mencegah replay.",
          test: [errCode("invalid_signature")],
        }),
      ],
    },
    {
      name: "31. Pendaftaran Sub-Merchant Piti (LIVE - manual)",
      description: [
        "Folder ini membuat merchant sungguhan di akun induk Piti. Jalankan manual hanya dengan data mitra yang benar dan setelah owner menyetujui pengiriman data.",
        "Syarat: jalankan setelah business dibuat (folder 2), login sebagai OWNER, migrasi PitiSubMerchant sudah diterapkan, PITI_SECRET_KEY live owner, dan Multi-Merchant aktif di Piti.",
        "Isi partnerLegalName, partnerDisplayName, partnerOwnerName, dan partnerOwnerEmail. Verification/payout payload harus memakai field wajib terbaru dari Piti. PII hanya diteruskan ke Piti.",
        "Create dilewati kecuali pitiLiveCreateConfirmed diubah manual menjadi YES. Setelah satu create, kembalikan ke NO. Idempotency-Key disimpan; kosongkan key hanya untuk merchant baru.",
      ].join("\n"),
      item: [
        login("1. Login Owner", "ownerEmail", "ownerPassword"),
        r("2. Buat merchant Piti (LIVE)", "POST", `${B}/piti/sub-merchants`, {
          body: {
            name: "{{partnerLegalName}}",
            displayName: "{{partnerDisplayName}}",
            owner: { name: "{{partnerOwnerName}}", email: "{{partnerOwnerEmail}}" },
            consent: true,
          },
          headers: [{ key: "Idempotency-Key", value: "{{pitiSubMerchantIdempotencyKey}}" }],
          pre: [
            "if (pm.collectionVariables.get('pitiLiveCreateConfirmed') !== 'YES') { console.warn('Create live dibatalkan. Ubah pitiLiveCreateConfirmed ke YES hanya setelah semua data dan izin mitra siap.'); pm.execution.skipRequest(); }",
            "let key = pm.collectionVariables.get('pitiSubMerchantIdempotencyKey');",
            "if (!key) { key = pm.variables.replaceIn('{{$guid}}'); pm.collectionVariables.set('pitiSubMerchantIdempotencyKey', key); }",
          ],
          code: 201,
          description: "Membuat merchant mandiri di Piti LIVE. Jangan gunakan data contoh. ID lokal disimpan ke subMerchantId.",
          test: [save("subMerchantId")],
        }),
        r("3. Kirim data verifikasi", "PATCH", `${B}/piti/sub-merchants/{{subMerchantId}}/verification`, {
          rawBody: "{{pitiVerificationPayload}}",
          description: "Ganti pitiVerificationPayload dengan object JSON berisi field verifikasi yang Piti minta.",
        }),
        r("4. Kirim rekening pencairan", "PUT", `${B}/piti/sub-merchants/{{subMerchantId}}/payout-account`, {
          rawBody: "{{pitiPayoutAccountPayload}}",
          description: "Ganti pitiPayoutAccountPayload dengan object JSON rekening atas nama mitra.",
        }),
        r("5. Upload dokumen verifikasi", "POST", `${B}/piti/sub-merchants/{{subMerchantId}}/documents`, {
          file: { field: "file", textFields: [{ key: "kind", value: "{{pitiDocumentKind}}" }] },
          description: "Pilih file di Postman, isi pitiDocumentKind sesuai jenis dokumen. Maksimal 5 MB (akta maksimal 15 MB). Qrave meneruskan bytes mentah ke Piti dengan kind di query dan nama file di X-Filename.",
          code: 201,
        }),
        r("5b. Kirim tautan swafoto (perorangan)", "POST", `${B}/piti/sub-merchants/{{subMerchantId}}/verification/selfie-link`, {
          body: { email: "{{partnerOwnerEmail}}" },
          description: "Hanya untuk business_type individual. Piti mengirim email berisi tautan kamera (7 hari, sekali pakai) ke pemilik mitra. Swafoto tidak bisa di-upload sebagai file.",
        }),
        r("6. Submit verifikasi ke Piti", "POST", `${B}/piti/sub-merchants/{{subMerchantId}}/submit`, {
          body: { consent: true },
          description: "Body default {consent:true}. Jika Piti membalas terms_required, tambahkan acceptTerms sesuai versi terms Piti; sertakan ownerEmail bila Piti meminta email pemilik untuk konfirmasi terms.",
        }),
        r("7. Sinkronkan status Piti", "GET", `${B}/piti/sub-merchants/{{subMerchantId}}`, {
          description: "Membaca status terbaru dari Piti dan menyimpannya di Qrave.",
        }),
        r("8. Lihat kelengkapan verifikasi", "GET", `${B}/piti/sub-merchants/{{subMerchantId}}/verification`, {
          description: "Menampilkan `verification` dari Piti: missing, steps, documents, payoutAccount (nomor tersamar), reviewNote, reviewItems.",
        }),
        r("9. Kirim ulang tautan tanda tangan PKS", "POST", `${B}/piti/sub-merchants/{{subMerchantId}}/agreement/sign-link`, {
          body: { name: "{{partnerOwnerName}}", email: "{{partnerOwnerEmail}}" },
          description: "Untuk mitra perusahaan yang belum menandatangani PKS. Tautan baru berlaku 30 hari; tautan lama tidak berlaku. Kosongkan body untuk memakai penanda tangan yang sama.",
        }),
        r("10. Daftar pengajuan", "GET", `${B}/piti/sub-merchants`),
      ],
    },
    {
      name: "32. Stok Barang Jadi",
      description:
        "Stok per outlet untuk barang satuan (mis. minuman botol). Berkurang saat order dibuat, kembali saat order batal / item dihapus. Semua staf melihat; MANAGER ke atas mengubah. Produk bervarian: sertakan `variantId`.",
      item: [
        login("1. Login Owner", "ownerEmail", "ownerPassword"),
        r("2. Mulai Lacak Stok", "PUT", `${O}/stock/tracking`, {
          body: { productId: "{{productId}}", trackStock: true, quantity: 1 },
          description: "`quantity` = stok awal, wajib saat trackStock true.",
          test: ["pm.test('stok 1', () => pm.expect(pm.response.json().data.stockQty).to.eql(1));"],
        }),
        r("3. Barang Masuk (Restock)", "POST", `${O}/stock/movements`, {
          body: { type: "RESTOCK", productId: "{{productId}}", quantity: 2, reason: "Kiriman supplier" },
          code: 201,
          description: "`Idempotency-Key` disarankan, supaya kirim ulang tidak menambah dua kali.",
          test: ["pm.test('stok 3', () => pm.expect(pm.response.json().data.stockQty).to.eql(3));"],
        }),
        r("4. Rusak / Terbuang", "POST", `${O}/stock/movements`, {
          body: { type: "WASTE", productId: "{{productId}}", quantity: 1, reason: "Botol pecah" },
          code: 201,
          test: ["pm.test('stok 2', () => pm.expect(pm.response.json().data.stockQty).to.eql(2));"],
        }),
        r("5. Koreksi Hitung Fisik", "POST", `${O}/stock/movements`, {
          body: { type: "CORRECTION", productId: "{{productId}}", quantity: 1, reason: "Stok opname" },
          code: 201,
          description: "`quantity` = sisa stok yang benar, bukan selisihnya.",
          test: ["pm.test('stok 1', () => pm.expect(pm.response.json().data.stockQty).to.eql(1));"],
        }),
        r("6. Pesan Melebihi Stok (400)", "POST", `${O}/orders`, {
          body: { orderType: "TAKEAWAY", items: [{ productId: "{{productId}}", quantity: 2, modifierOptionIds: ["{{modifierOptionId}}"] }] },
          code: 400,
          test: ["pm.test('insufficient_stock', () => pm.expect(pm.response.json().error.fields['items.0.productId']).to.eql(['insufficient_stock:1']));"],
        }),
        r("7. Pesan Sisa Terakhir", "POST", `${O}/orders`, {
          body: { orderType: "TAKEAWAY", items: [{ productId: "{{productId}}", quantity: 1, modifierOptionIds: ["{{modifierOptionId}}"] }] },
          code: 201,
          test: [save("stockOrderId")],
        }),
        r("8. Daftar Stok (Habis)", "GET", `${O}/stock?tracked=true`, {
          test: ["pm.test('habis', () => pm.expect(pm.response.json().data[0].soldOut).to.eql(true));"],
        }),
        r("9. Batalkan Order (Stok Kembali)", "POST", `${O}/orders/{{stockOrderId}}/cancel`, {
          body: { reason: "Uji stok" },
        }),
        r("10. Riwayat Stok", "GET", `${O}/stock/movements?productId={{productId}}`, {
          description: "Filter lain: `variantId`, `type`, `from`, `to` (mis. from=2026-12-01T00:00:00Z).",
          test: ["pm.test('RETURN, sisa 1', () => pm.expect(pm.response.json().data[0].balanceAfter).to.eql(1));"],
        }),
        r("11. Atur Batas Stok Menipis (Pro)", "PUT", `${O}/stock/threshold`, {
          body: { productId: "{{productId}}", lowStockThreshold: 3 },
          description: "Kasir menerima event `stock:low` saat sisa turun ke batas ini. null = hapus batas. Butuh paket PRO (folder 24).",
          test: ["pm.test('menipis', () => pm.expect(pm.response.json().data.lowStock).to.eql(true));"],
        }),
        r("12. Daftar Stok Menipis (Pro)", "GET", `${O}/stock?low=true`, {
          test: ["pm.test('1 barang', () => pm.expect(pm.response.json().data.length).to.eql(1));"],
        }),
        r("13. Laporan Mutasi Stok (Pro)", "GET", `${O}/reports/stock`, {
          description: "awal + masuk - terjual + kembali - terbuang + koreksi = akhir. from/to = YYYY-MM-DD, kosong = hari ini.",
          test: [
            "const i = pm.response.json().data.items[0];",
            "pm.test('cocok', () => pm.expect(i.opening + i.restock - i.sold + i.returned - i.waste + i.correction).to.eql(i.closing));",
          ],
        }),
        r("14. Ekspor CSV Stok (Pro)", "GET", `${O}/reports/stock.csv`, {
          test: ["pm.test('text/csv', () => pm.expect(pm.response.headers.get('Content-Type')).to.include('text/csv'));"],
        }),
        r("15. Berhenti Lacak Stok", "PUT", `${O}/stock/tracking`, {
          body: { productId: "{{productId}}", trackStock: false },
          test: ["pm.test('tidak dilacak', () => pm.expect(pm.response.json().data.stockQty).to.eql(null));"],
        }),
      ],
    },
  ];
};

module.exports = { description, variables, folders };
