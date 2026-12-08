import { prisma } from "../src/config/prisma";
import { csvCell } from "../src/modules/report/report.service";
import { addOutletMember, createUser, openShift, resetDbWithPlans, setPlan } from "./helpers/db";
import { loginAs } from "./helpers/http";

beforeEach(resetDbWithPlans);
afterAll(() => prisma.$disconnect());

const DAY = "2026-12-03";

// Business PRO, outlet Pusat (WIB) + Cabang (WITA). Kopi (kategori Minuman) 20.000, Roti (tanpa kategori) 15.000.
const setup = async (plan = "PRO") => {
  await createUser({ email: "owner@test.com" });
  const { agent: owner } = await loginAs("owner@test.com");
  const businessId = (await owner.post("/api/v1/businesses").send({ name: "Kopi Senja" })).body.data.id as string;
  await setPlan(businessId, plan);
  const B = `/api/v1/businesses/${businessId}`;
  const outlet = async (name: string, code: string, timezone: string) => {
    const res = await owner.post(`${B}/outlets`).send({ name, code, timezone });
    const id = res.body.data?.id as string;
    if (id) await openShift(id);
    return id;
  };
  const pusatId = await outlet("Pusat", "PST", "Asia/Jakarta");
  const O = `/api/v1/outlets/${pusatId}`;

  const minuman = (await owner.post(`${B}/categories`).send({ name: "Minuman" })).body.data;
  const kopi = (await owner.post(`${B}/products`).send({ name: "Kopi", categoryId: minuman.id })).body.data;
  const roti = (await owner.post(`${B}/products`).send({ name: "Roti" })).body.data;

  const priceAt = async (outletId: string) => {
    await owner.put(`/api/v1/outlets/${outletId}/products/${kopi.id}/price`).send({ price: 20000 });
    await owner.put(`/api/v1/outlets/${outletId}/products/${roti.id}/price`).send({ price: 15000 });
  };
  await priceAt(pusatId);

  // Order tunai di `outletId` yang lunas pada `paidAt` (UTC).
  const sale = async (outletId: string, items: { productId: string; quantity: number }[], paidAt: string) => {
    const P = `/api/v1/outlets/${outletId}`;
    const orderId = (await owner.post(`${P}/orders`).send({ orderType: "TAKEAWAY", items })).body.data.id as string;
    const res = await owner.post(`${P}/orders/${orderId}/payments`).send({ method: "CASH", cashReceived: 500000 });
    expect(res.status).toBe(201);
    const paymentId = res.body.data.payment.id as string;
    await prisma.payment.update({ where: { id: paymentId }, data: { paidAt: new Date(paidAt) } });
    return { orderId, paymentId };
  };

  return { owner, businessId, B, O, pusatId, outlet, priceAt, kopi, roti, minuman, sale };
};

describe("jam ramai", () => {
  it("24 baris jam WIB; penjualan masuk ke jam lokal outlet", async () => {
    const s = await setup();
    await s.sale(s.pusatId, [{ productId: s.kopi.id, quantity: 1 }], "2026-12-03T03:15:00Z"); // 10.15 WIB
    await s.sale(s.pusatId, [{ productId: s.kopi.id, quantity: 2 }], "2026-12-03T03:45:00Z"); // 10.45 WIB
    await s.sale(s.pusatId, [{ productId: s.roti.id, quantity: 1 }], "2026-12-03T12:05:00Z"); // 19.05 WIB

    const res = await s.owner.get(`${s.O}/reports/hourly?from=${DAY}&to=${DAY}`);
    expect(res.status).toBe(200);
    const hours = res.body.data.hours;
    expect(hours).toHaveLength(24);
    expect(hours[10]).toEqual({ hour: 10, orderCount: 2, sales: "60000" });
    expect(hours[19]).toEqual({ hour: 19, orderCount: 1, sales: "15000" });
    expect(hours[3]).toEqual({ hour: 3, orderCount: 0, sales: "0" });
  });
});

describe("per kategori", () => {
  it("produk tanpa kategori dikelompokkan sebagai 'Tanpa kategori'", async () => {
    const s = await setup();
    await s.sale(s.pusatId, [{ productId: s.kopi.id, quantity: 3 }, { productId: s.roti.id, quantity: 1 }], "2026-12-03T03:00:00Z");

    const res = await s.owner.get(`${s.O}/reports/categories?from=${DAY}&to=${DAY}`);
    expect(res.status).toBe(200);
    expect(res.body.data.categories).toEqual([
      { categoryId: s.minuman.id, name: "Minuman", quantity: 3, sales: "60000" },
      { categoryId: null, name: "Tanpa kategori", quantity: 1, sales: "15000" },
    ]);
  });
});

describe("ekspor CSV", () => {
  it("file CSV ber-BOM, header Indonesia, lunas & refund, waktu lokal outlet", async () => {
    const s = await setup();
    await s.sale(s.pusatId, [{ productId: s.kopi.id, quantity: 1 }], "2026-12-03T03:15:00Z");
    const refunded = await s.sale(s.pusatId, [{ productId: s.roti.id, quantity: 2 }], "2026-12-03T04:00:00Z");
    expect((await s.owner.post(`${s.O}/payments/${refunded.paymentId}/refund`).send({ reason: "Salah input" })).status).toBe(200);

    const res = await s.owner.get(`${s.O}/reports/orders.csv?from=${DAY}&to=${DAY}`).buffer(true).parse((r, cb) => {
      let data = "";
      r.setEncoding("utf8");
      r.on("data", (c: string) => (data += c));
      r.on("end", () => cb(null, data));
    });
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.headers["content-disposition"]).toContain(`penjualan-${DAY}-sd-${DAY}.csv`);

    const text = res.body as string;
    expect(text.charCodeAt(0)).toBe(0xfeff);
    const lines = text.slice(1).trimEnd().split("\r\n");
    expect(lines[0]).toBe("Waktu Lunas,No. Order,Tipe,Sumber,Metode,Kanal,Status,Subtotal,Diskon,Pajak,Service Charge,Total,Refund Tunai");
    expect(lines).toHaveLength(3);
    expect(lines[1]).toMatch(/^2026-12-03 10:15,.+,TAKEAWAY,POS,CASH,Kasir,Lunas,20000,0,0,0,20000,0$/);
    expect(lines[2]).toMatch(/^2026-12-03 11:00,.+,Refund,30000,0,0,0,30000,0$/);
  });

  it("csvCell: kutip untuk koma/kutip, cegah rumus Excel", () => {
    expect(csvCell("Kopi, Susu")).toBe('"Kopi, Susu"');
    expect(csvCell('Kata "enak"')).toBe('"Kata ""enak"""');
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell("-1")).toBe("'-1");
    expect(csvCell(20000)).toBe("20000");
  });
});

describe("perbandingan antar outlet", () => {
  it("tiap outlet memakai zona waktunya sendiri; outlet tanpa penjualan tetap muncul", async () => {
    const s = await setup();
    const cabangId = await s.outlet("Cabang", "CBG", "Asia/Makassar");
    await s.outlet("Baru", "BRU", "Asia/Jakarta");
    await s.priceAt(cabangId);

    await s.sale(s.pusatId, [{ productId: s.kopi.id, quantity: 2 }], "2026-12-03T03:00:00Z");
    await s.sale(s.pusatId, [{ productId: s.kopi.id, quantity: 1 }], "2026-12-03T05:00:00Z");
    // 16.30 UTC tgl 3 = 00.30 WITA tgl 4 (tidak masuk) tapi masih 23.30 WIB tgl 3.
    await s.sale(cabangId, [{ productId: s.roti.id, quantity: 1 }], "2026-12-03T16:30:00Z");
    await s.sale(cabangId, [{ productId: s.roti.id, quantity: 2 }], "2026-12-03T08:00:00Z");

    const res = await s.owner.get(`${s.B}/reports/outlets?from=${DAY}&to=${DAY}`);
    expect(res.status).toBe(200);
    expect(res.body.data.range).toEqual({ from: DAY, to: DAY });
    expect(res.body.data.outlets).toEqual([
      expect.objectContaining({ name: "Pusat", timezone: "Asia/Jakarta", orderCount: 2, sales: "60000", averageOrder: "30000" }),
      expect.objectContaining({ name: "Cabang", timezone: "Asia/Makassar", orderCount: 1, sales: "30000" }),
      expect.objectContaining({ name: "Baru", orderCount: 0, sales: "0", averageOrder: "0", refunds: { count: 0, amount: "0" } }),
    ]);
  });

  it("manager outlet: laporan outlet boleh, perbandingan antar outlet tidak (bukan anggota business → 404)", async () => {
    const s = await setup();
    const u = await createUser({ email: "manager@test.com" });
    await addOutletMember(s.pusatId, u.id, "MANAGER");
    const { agent } = await loginAs("manager@test.com");
    expect((await agent.get(`${s.B}/reports/outlets`)).status).toBe(404);
    expect((await agent.get(`${s.O}/reports/hourly`)).status).toBe(200);
  });
});

describe("khusus paket Pro", () => {
  it("BASIC → 403 plan_feature_unavailable di semua laporan lanjutan; laporan dasar tetap bisa", async () => {
    const s = await setup("BASIC");
    for (const path of [`${s.O}/reports/hourly`, `${s.O}/reports/categories`, `${s.O}/reports/orders.csv`, `${s.B}/reports/outlets`]) {
      const res = await s.owner.get(path);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("plan_feature_unavailable");
    }
    expect((await s.owner.get(`${s.O}/reports/summary`)).status).toBe(200);
  });
});
