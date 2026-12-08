import { prisma } from "../src/config/prisma";
import { businessDate } from "../src/lib/counter";
import { addOutletMember, createUser, openShift, resetDbWithPlans, setPlan } from "./helpers/db";
import { loginAs } from "./helpers/http";

beforeEach(resetDbWithPlans);
afterAll(() => prisma.$disconnect());

// Outlet Asia/Jakarta, Kopi 20.000 & Teh 10.000 (tanpa pajak), manager + kasir + dapur.
const setup = async (plan = "BASIC") => {
  await createUser({ email: "owner@test.com" });
  const { agent: owner } = await loginAs("owner@test.com");
  const businessId = (await owner.post("/api/v1/businesses").send({ name: "Kopi Senja" })).body.data.id as string;
  await setPlan(businessId, plan);
  const B = `/api/v1/businesses/${businessId}`;
  const outletId = (await owner.post(`${B}/outlets`).send({ name: "Pusat", code: "PST" })).body.data.id as string;
  await openShift(outletId);
  const O = `/api/v1/outlets/${outletId}`;

  const kopi = (await owner.post(`${B}/products`).send({ name: "Kopi" })).body.data;
  const teh = (await owner.post(`${B}/products`).send({ name: "Teh" })).body.data;
  await owner.put(`${O}/products/${kopi.id}/price`).send({ price: 20000 });
  await owner.put(`${O}/products/${teh.id}/price`).send({ price: 10000 });

  const order = async (items: { productId: string; quantity: number }[]) =>
    (await owner.post(`${O}/orders`).send({ orderType: "TAKEAWAY", items })).body.data.id as string;
  const pay = async (orderId: string, method: "CASH" | "QRIS") => {
    const body = method === "CASH" ? { method, cashReceived: 100000 } : { method };
    const res = await owner.post(`${O}/orders/${orderId}/payments`).send(body);
    expect(res.status).toBe(201);
    return res.body.data.payment.id as string;
  };
  const report = (path: string, query = "") => owner.get(`${O}/reports/${path}${query}`);
  return { owner, businessId, outletId, O, kopi, teh, order, pay, report };
};

type Setup = Awaited<ReturnType<typeof setup>>;

// A: 2 Kopi tunai · B: 1 Kopi + 2 Teh QRIS kasir · C: 1 Teh tunai lalu refund
// D: 1 Kopi batal sebelum bayar · E: 1 Teh belum dibayar · F: 1 Kopi lunas online
const seedDay = async (s: Setup) => {
  await s.pay(await s.order([{ productId: s.kopi.id, quantity: 2 }]), "CASH");
  await s.pay(await s.order([{ productId: s.kopi.id, quantity: 1 }, { productId: s.teh.id, quantity: 2 }]), "QRIS");

  const refunded = await s.pay(await s.order([{ productId: s.teh.id, quantity: 1 }]), "CASH");
  expect((await s.owner.post(`${s.O}/payments/${refunded}/refund`).send({ reason: "Salah input" })).status).toBe(200);

  const cancelled = await s.order([{ productId: s.kopi.id, quantity: 1 }]);
  expect((await s.owner.post(`${s.O}/orders/${cancelled}/cancel`).send({ reason: "Pelanggan batal" })).status).toBe(200);

  await s.order([{ productId: s.teh.id, quantity: 1 }]);

  // Simulasi lunas lewat payment gateway (provider terisi).
  const online = await s.pay(await s.order([{ productId: s.kopi.id, quantity: 1 }]), "QRIS");
  await prisma.payment.update({ where: { id: online }, data: { provider: "midtrans" } });
};

describe("ringkasan penjualan", () => {
  it("menghitung order lunas, refund, batal, dan per metode bayar (default hari ini)", async () => {
    const s = await setup();
    await seedDay(s);

    const res = await s.report("summary");
    expect(res.status).toBe(200);
    const today = businessDate("Asia/Jakarta");
    expect(res.body.data).toMatchObject({
      range: { from: today, to: today, timezone: "Asia/Jakarta" },
      sales: {
        orderCount: 3,
        subtotal: "100000",
        discount: "0",
        tax: "0",
        serviceCharge: "0",
        total: "100000",
        averageOrder: "33333",
      },
      refunds: { count: 1, amount: "10000" },
      cancelledOrders: 1,
    });
    expect(res.body.data.paymentMethods).toEqual(
      expect.arrayContaining([
        { method: "CASH", channel: "CASHIER", orderCount: 1, amount: "40000" },
        { method: "QRIS", channel: "CASHIER", orderCount: 1, amount: "40000" },
        { method: "QRIS", channel: "ONLINE", orderCount: 1, amount: "20000" },
      ]),
    );
    expect(res.body.data.paymentMethods).toHaveLength(3);
  });

  it("belum ada penjualan → semua 0, rata-rata 0", async () => {
    const s = await setup();
    const res = await s.report("summary");
    expect(res.body.data).toMatchObject({
      sales: { orderCount: 0, total: "0", averageOrder: "0" },
      refunds: { count: 0, amount: "0" },
      cancelledOrders: 0,
      paymentMethods: [],
    });
  });
});

describe("tanggal menurut zona waktu outlet", () => {
  it("lunas 00.30 WIB tanggal 4 (= 17.30 UTC tanggal 3) masuk tanggal 4", async () => {
    const s = await setup();
    const paymentId = await s.pay(await s.order([{ productId: s.kopi.id, quantity: 1 }]), "CASH");
    await prisma.payment.update({ where: { id: paymentId }, data: { paidAt: new Date("2026-12-03T17:30:00Z") } });

    const on = (d: string) => s.report("summary", `?from=${d}&to=${d}`);
    expect((await on("2026-12-04")).body.data.sales.orderCount).toBe(1);
    expect((await on("2026-12-03")).body.data.sales.orderCount).toBe(0);

    const daily = await s.report("daily", "?from=2026-12-02&to=2026-12-04");
    expect(daily.status).toBe(200);
    expect(daily.body.data.days).toEqual([
      { date: "2026-12-02", orderCount: 0, sales: "0" },
      { date: "2026-12-03", orderCount: 0, sales: "0" },
      { date: "2026-12-04", orderCount: 1, sales: "20000" },
    ]);
  });

  it("hanya `from` → sampai hari ini; hanya `to` → satu hari", async () => {
    const s = await setup();
    const today = businessDate("Asia/Jakarta");
    expect((await s.report("summary", "?from=2026-01-01")).body.data.range).toMatchObject({ from: "2026-01-01", to: today });
    expect((await s.report("summary", "?to=2026-06-30")).body.data.range).toMatchObject({ from: "2026-06-30", to: "2026-06-30" });
  });
});

describe("produk terlaris", () => {
  it("urut jumlah terjual; refund & batal tidak dihitung; limit", async () => {
    const s = await setup();
    await seedDay(s);

    const res = await s.report("top-products");
    expect(res.status).toBe(200);
    expect(res.body.data.products).toEqual([
      { productId: s.kopi.id, name: "Kopi", quantity: 4, sales: "80000" },
      { productId: s.teh.id, name: "Teh", quantity: 2, sales: "20000" },
    ]);

    const one = await s.report("top-products", "?limit=1");
    expect(one.body.data.products.map((p: any) => p.name)).toEqual(["Kopi"]);
  });

  it("produk yang sudah dihapus tetap muncul dengan nama snapshot", async () => {
    const s = await setup();
    await s.pay(await s.order([{ productId: s.teh.id, quantity: 3 }]), "CASH");
    await prisma.orderItem.updateMany({ where: { productId: s.teh.id }, data: { productId: null } });

    const res = await s.report("top-products");
    expect(res.body.data.products).toEqual([{ productId: null, name: "Teh", quantity: 3, sales: "30000" }]);
  });
});

describe("validasi & akses", () => {
  it("tanggal tidak valid, terbalik, atau lebih dari 366 hari → 400", async () => {
    const s = await setup();
    for (const q of ["?from=2026-13-01", "?from=2026-12-05&to=2026-12-01", "?from=2025-01-01&to=2026-12-31", "?limit=0"]) {
      const path = q === "?limit=0" ? "top-products" : "summary";
      const res = await s.report(path, q);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("validation_failed");
    }
  });

  it("manager boleh; kasir & dapur 403; orang luar 404", async () => {
    const s = await setup();
    for (const [email, role, status] of [
      ["manager@test.com", "MANAGER", 200],
      ["kasir@test.com", "CASHIER", 403],
      ["dapur@test.com", "KITCHEN_STAFF", 403],
    ] as const) {
      const u = await createUser({ email });
      await addOutletMember(s.outletId, u.id, role);
      const { agent } = await loginAs(email);
      for (const path of ["summary", "daily", "top-products"]) {
        expect((await agent.get(`${s.O}/reports/${path}`)).status).toBe(status);
      }
    }
    await createUser({ email: "lain@test.com" });
    const { agent: other } = await loginAs("lain@test.com");
    expect((await other.get(`${s.O}/reports/summary`)).status).toBe(404);
  });

  it("laporan dasar tersedia di paket FREE", async () => {
    const s = await setup("FREE");
    expect((await s.report("summary")).status).toBe(200);
    expect((await s.report("daily")).status).toBe(200);
    expect((await s.report("top-products")).status).toBe(200);
  });
});
