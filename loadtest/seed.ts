// Data uji untuk load test. HANYA untuk database yang namanya mengandung "loadtest".
// Jalankan lewat: npm run loadtest:seed   (lihat loadtest/README.md)
//
// Isi (bisa diubah lewat env):
//   LT_BUSINESSES        jumlah usaha (paket PRO)            default 20
//   LT_OUTLETS           outlet per usaha                     default 2
//   LT_TABLES            meja per outlet                      default 20
//   LT_HISTORY_DAYS      hari riwayat order lunas             default 60
//   LT_ORDERS_PER_DAY    order lunas per outlet per hari      default 150
//
// Hasil: loadtest/.data/fixtures.json (dibaca skenario k6).

import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { prisma } from "../src/config/prisma";
import { hashPassword } from "../src/lib/hash-password";
import { seedPlans } from "../src/modules/plan/plan.seed";
import { startSubscription } from "../src/modules/plan/plan.service";

export const LOADTEST_PASSWORD = "loadtest-password-123";

const num = (name: string, fallback: number) => {
  const v = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(v) || v < 0) throw new Error(`${name} harus bilangan bulat >= 0`);
  return v;
};

const BUSINESSES = num("LT_BUSINESSES", 20);
const OUTLETS = num("LT_OUTLETS", 2);
const TABLES = num("LT_TABLES", 20);
const HISTORY_DAYS = num("LT_HISTORY_DAYS", 60);
const ORDERS_PER_DAY = num("LT_ORDERS_PER_DAY", 150);

const CATEGORIES = ["Makanan", "Minuman", "Camilan", "Kopi", "Penutup"];
const PRODUCTS_PER_CATEGORY = 6;

const qrToken = () => randomBytes(16).toString("base64url");

const assertLoadtestDb = () => {
  const dbName = new URL(process.env.DATABASE_URL!).pathname.slice(1);
  if (!dbName.includes("loadtest")) {
    throw new Error(`Seed load test hanya untuk database *loadtest*, bukan "${dbName}"`);
  }
};

const truncateAll = async () => {
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  if (tables.length === 0) return;
  const list = tables.map((t) => `"public"."${t.tablename}"`).join(", ");
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
};

type OutletFixture = {
  outletId: string;
  businessId: string;
  qrTokens: string[];
  tableIds: string[];
  staff: { manager: string; cashier: string; kitchen: string };
  // Menu yang dipakai skenario order.
  products: string[];
  variantProducts: { productId: string; variantIds: string[] }[];
  modifierProducts: { productId: string; optionIds: string[] }[];
};

const seedBusiness = async (b: number, passwordHash: string, pro: string) => {
  const owner = await prisma.user.create({
    data: {
      email: `owner${b}@loadtest.invalid`,
      name: `Owner ${b}`,
      passwordHash,
      emailVerifiedAt: new Date(),
    },
  });
  const business = await prisma.business.create({
    data: {
      name: `Usaha Load Test ${b}`,
      slug: `loadtest-${b}`,
      members: { create: { userId: owner.id, role: "OWNER" } },
    },
  });
  await prisma.$transaction((tx) =>
    startSubscription(tx, { businessId: business.id, planPriceId: pro, periodEnd: null }),
  );

  // Katalog (milik usaha, sama untuk semua outlet).
  const spicy = await prisma.modifierGroup.create({
    data: {
      businessId: business.id,
      name: "Level pedas",
      minSelection: 0,
      maxSelection: 1,
      options: {
        create: [
          { name: "Tidak pedas", sortOrder: 0 },
          { name: "Sedang", sortOrder: 1 },
          { name: "Pedas", priceAdjustment: 2000, sortOrder: 2 },
        ],
      },
    },
    include: { options: true },
  });

  const productIds: string[] = [];
  for (const [ci, categoryName] of CATEGORIES.entries()) {
    const category = await prisma.category.create({
      data: { businessId: business.id, name: categoryName, sortOrder: ci },
    });
    for (let p = 1; p <= PRODUCTS_PER_CATEGORY; p++) {
      const product = await prisma.product.create({
        data: {
          businessId: business.id,
          categoryId: category.id,
          name: `${categoryName} ${p}`,
          sku: `LT-${ci}-${p}`,
        },
      });
      productIds.push(product.id);
    }
  }

  // 2 produk punya varian (ukuran), 4 produk punya modifier "Level pedas".
  const variantProductIds = productIds.slice(6, 8); // kategori Minuman
  const variants = new Map<string, string[]>();
  for (const productId of variantProductIds) {
    const created = await Promise.all(
      ["Regular", "Large"].map((name, sortOrder) =>
        prisma.productVariant.create({ data: { productId, name, sortOrder } }),
      ),
    );
    variants.set(productId, created.map((v) => v.id));
  }
  const modifierProductIds = productIds.slice(0, 4); // kategori Makanan
  await prisma.productModifierGroup.createMany({
    data: modifierProductIds.map((productId) => ({ productId, modifierGroupId: spicy.id })),
  });

  const outlets: OutletFixture[] = [];
  for (let o = 1; o <= OUTLETS; o++) {
    const outlet = await prisma.outlet.create({
      data: { businessId: business.id, name: `Outlet ${b}-${o}`, code: `LT-${b}-${o}` },
    });
    await prisma.outletChargeSetting.create({
      data: {
        outletId: outlet.id,
        taxMode: "ADDED",
        taxName: "PB1",
        taxRate: 10,
        serviceChargeMode: "ADDED",
        serviceChargeName: "Service",
        serviceChargeRate: 5,
      },
    });

    await prisma.outletProduct.createMany({
      data: productIds.map((productId, i) => ({
        outletId: outlet.id,
        productId,
        price: 15000 + (i % 10) * 2500,
      })),
    });
    await prisma.outletProductVariant.createMany({
      data: [...variants.values()].flatMap(([regular, large]) => [
        { outletId: outlet.id, variantId: regular!, price: 18000 },
        { outletId: outlet.id, variantId: large!, price: 23000 },
      ]),
    });

    const tables = [];
    for (let t = 1; t <= TABLES; t++) {
      tables.push({ outletId: outlet.id, name: `Meja ${t}`, capacity: 4, qrToken: qrToken() });
    }
    await prisma.restaurantTable.createMany({ data: tables });
    const savedTables = await prisma.restaurantTable.findMany({
      where: { outletId: outlet.id },
      select: { id: true, qrToken: true },
      orderBy: { name: "asc" },
    });

    const staff = { manager: "", cashier: "", kitchen: "" };
    const roles = [
      ["manager", "MANAGER"],
      ["cashier", "CASHIER"],
      ["kitchen", "KITCHEN_STAFF"],
    ] as const;
    let cashierId = "";
    for (const [key, role] of roles) {
      const email = `b${b}o${o}-${key}@loadtest.invalid`;
      const user = await prisma.user.create({
        data: { email, name: `${role} ${b}-${o}`, passwordHash, emailVerifiedAt: new Date() },
      });
      await prisma.outletMember.create({ data: { outletId: outlet.id, userId: user.id, role } });
      staff[key] = email;
      if (key === "cashier") cashierId = user.id;
    }

    // Pembayaran tunai butuh shift kasir yang buka.
    await prisma.cashShift.create({
      data: { outletId: outlet.id, openingCash: 500000, openedById: cashierId },
    });

    outlets.push({
      outletId: outlet.id,
      businessId: business.id,
      qrTokens: savedTables.map((t) => t.qrToken),
      tableIds: savedTables.map((t) => t.id),
      staff,
      products: productIds.filter(
        (id) => !variantProductIds.includes(id) && !modifierProductIds.includes(id),
      ),
      variantProducts: [...variants.entries()].map(([productId, variantIds]) => ({
        productId,
        variantIds,
      })),
      modifierProducts: modifierProductIds.map((productId) => ({
        productId,
        optionIds: spicy.options.map((op) => op.id),
      })),
    });
  }

  return { ownerEmail: owner.email, businessId: business.id, outlets };
};

// Riwayat order lunas lewat SQL (cepat): tiap order 2 item, 1 pembayaran PAID.
// Supaya query laporan diuji terhadap tabel yang besar, bukan tabel kosong.
const seedHistory = async (outletId: string) => {
  if (HISTORY_DAYS === 0 || ORDERS_PER_DAY === 0) return;
  const total = HISTORY_DAYS * ORDERS_PER_DAY;

  await prisma.$executeRaw`
    WITH menu AS (
      SELECT op."productId", p."name", op."price",
             ROW_NUMBER() OVER (ORDER BY p."sku") - 1 AS idx,
             COUNT(*) OVER () AS cnt
      FROM "OutletProduct" op JOIN "Product" p ON p."id" = op."productId"
      WHERE op."outletId" = ${outletId}::uuid
    ),
    g AS (
      SELECT n,
             gen_random_uuid() AS order_id,
             -- Tersebar rata ke belakang HISTORY_DAYS hari, jam 10.00–21.59 WIB.
             (date_trunc('day', now()) - ((n % ${HISTORY_DAYS}) + 1) * interval '1 day')
               + interval '3 hours' + (random() * interval '12 hours') AS at
      FROM generate_series(1, ${total}) AS n
    ),
    items AS (
      SELECT g.n, g.order_id, g.at, m."productId", m."name", m."price", k AS qty
      FROM g
      CROSS JOIN LATERAL (SELECT 1 AS k UNION ALL SELECT 2) q
      JOIN menu m ON m.idx = ((g.n * 7 + q.k * 3) % m.cnt)
    ),
    sums AS (
      SELECT order_id, MIN(n) AS n, MIN(at) AS at, SUM("price" * qty) AS subtotal
      FROM items GROUP BY order_id
    ),
    ins_orders AS (
      INSERT INTO "Order" ("id","outletId","orderNumber","orderType","source","status",
                           "subtotal","total","createdAt","updatedAt")
      SELECT order_id, ${outletId}::uuid, 'H-' || n, 'DINE_IN', 'POS', 'COMPLETED',
             subtotal, subtotal, at, at
      FROM sums
      RETURNING "id"
    ),
    ins_items AS (
      INSERT INTO "OrderItem" ("id","orderId","productId","productName","quantity",
                               "unitPrice","subtotal","createdAt","updatedAt")
      SELECT gen_random_uuid(), i.order_id, i."productId", i."name", i.qty,
             i."price", i."price" * i.qty, i.at, i.at
      FROM items i JOIN ins_orders o ON o."id" = i.order_id
      RETURNING 1
    )
    INSERT INTO "Payment" ("id","outletId","orderId","method","status","amount",
                           "cashReceived","changeAmount","paidAt","createdAt","updatedAt")
    SELECT gen_random_uuid(), ${outletId}::uuid, s.order_id, 'CASH', 'PAID', s.subtotal,
           s.subtotal, 0, s.at, s.at, s.at
    FROM sums s JOIN ins_orders o ON o."id" = s.order_id`;
};

const main = async () => {
  assertLoadtestDb();
  const started = Date.now();
  console.log("Mengosongkan database load test...");
  await truncateAll();
  await seedPlans(prisma);
  const pro = await prisma.planPrice.findFirstOrThrow({
    where: { plan: { code: "PRO" }, interval: "MONTHLY" },
  });
  const passwordHash = await hashPassword(LOADTEST_PASSWORD);

  const businesses = [];
  for (let b = 1; b <= BUSINESSES; b++) {
    businesses.push(await seedBusiness(b, passwordHash, pro.id));
    process.stdout.write(`\rUsaha ${b}/${BUSINESSES}`);
  }
  console.log();

  const outlets = businesses.flatMap((b) => b.outlets);
  for (const [i, outlet] of outlets.entries()) {
    await seedHistory(outlet.outletId);
    process.stdout.write(`\rRiwayat order outlet ${i + 1}/${outlets.length}`);
  }
  console.log();
  await prisma.$executeRawUnsafe("ANALYZE");

  const dir = join(__dirname, ".data");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "fixtures.json"),
    JSON.stringify(
      {
        password: LOADTEST_PASSWORD,
        businesses: businesses.map((b) => ({ ownerEmail: b.ownerEmail, businessId: b.businessId })),
        outlets,
      },
      null,
      2,
    ),
  );

  const [orders] = await prisma.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM "Order"`;
  console.log(
    `Selesai dalam ${Math.round((Date.now() - started) / 1000)} detik: ` +
      `${BUSINESSES} usaha, ${outlets.length} outlet, ${orders!.n} order riwayat.`,
  );
  console.log("Fixtures: loadtest/.data/fixtures.json");
};

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
