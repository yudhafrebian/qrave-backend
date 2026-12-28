import { prisma } from "../src/config/prisma";
import * as socket from "../src/realtime/socket";
import { addOutletMember, createUser, resetDbWithPlans, setPlan } from "./helpers/db";
import { loginAs } from "./helpers/http";

const emit = jest.spyOn(socket, "emitToCashier");
beforeEach(resetDbWithPlans);
afterAll(() => prisma.$disconnect());

// Teh (stok 10, batas 5) dan Kue varian S (stok 4, tanpa batas) + L (tidak dilacak).
const setup = async (plan = "PRO") => {
  await createUser({ email: "owner@test.com" });
  const { agent: owner } = await loginAs("owner@test.com");
  const businessId = (await owner.post("/api/v1/businesses").send({ name: "Kopi Senja" })).body.data.id as string;
  await setPlan(businessId, "PRO");
  const B = `/api/v1/businesses/${businessId}`;
  const outletId = (await owner.post(`${B}/outlets`).send({ name: "Pusat", code: "PST" })).body.data.id as string;
  const O = `/api/v1/outlets/${outletId}`;
  const cashierUser = await createUser({ email: "cashier@test.com" });
  await addOutletMember(outletId, cashierUser.id, "CASHIER");
  const { agent: cashier } = await loginAs("cashier@test.com");

  const teh = (await owner.post(`${B}/products`).send({ name: "Teh", sku: "TEH-1" })).body.data.id as string;
  const kue = (await owner.post(`${B}/products`).send({ name: "Kue" })).body.data.id as string;
  for (const id of [teh, kue]) await owner.put(`${O}/products/${id}/price`).send({ price: 10000 });
  const variant = async (name: string) => {
    const v = (await owner.post(`${B}/products/${kue}/variants`).send({ name })).body.data.id as string;
    await owner.put(`${O}/variants/${v}/price`).send({ price: 15000 });
    return v;
  };
  const kueS = await variant("S");
  const kueL = await variant("L");
  const track = (body: object) => owner.put(`${O}/stock/tracking`).send({ trackStock: true, ...body });
  await track({ productId: teh, quantity: 10 });
  await track({ productId: kue, variantId: kueS, quantity: 4 });
  const threshold = (body: object) => owner.put(`${O}/stock/threshold`).send(body);
  expect((await threshold({ productId: teh, lowStockThreshold: 5 })).body.data).toMatchObject({ lowStockThreshold: 5, lowStock: false });
  await setPlan(businessId, plan);

  const order = (quantity: number) =>
    owner.post(`${O}/orders`).send({ orderType: "TAKEAWAY", items: [{ productId: teh, quantity }] });
  const move = (body: object) => owner.post(`${O}/stock/movements`).send(body);
  const lowEvents = () => emit.mock.calls.filter((c) => c[1] === "stock:low").map((c) => c[2]);
  const low = async () => (await cashier.get(`${O}/stock?low=true`)).body.data;
  return { owner, cashier, businessId, O, outletId, teh, kue, kueS, kueL, track, threshold, order, move, lowEvents, low };
};

describe("peringatan stok menipis", () => {
  it("dikirim sekali saat melewati batas, lagi setelah diisi lalu turun lagi", async () => {
    const s = await setup();
    await s.order(4); // 6
    expect(s.lowEvents()).toEqual([]);
    expect(await s.low()).toEqual([]);
    await s.order(1); // 5 = batas
    await s.order(1); // 4: sudah diberitahukan
    expect(s.lowEvents()).toEqual([
      { productId: s.teh, variantId: null, productName: "Teh", variantName: null, stockQty: 5, lowStockThreshold: 5 },
    ]);
    expect(await s.low()).toMatchObject([{ productId: s.teh, stockQty: 4, lowStock: true, lowStockThreshold: 5 }]);

    await s.move({ type: "RESTOCK", productId: s.teh, quantity: 6 }); // 10
    expect(await s.low()).toEqual([]);
    await s.move({ type: "WASTE", productId: s.teh, quantity: 7, reason: "Botol pecah" }); // 3
    expect(s.lowEvents()).toHaveLength(2);
  });

  it("langsung habis → hanya event habis; tetap ada di daftar menipis", async () => {
    const s = await setup();
    emit.mockClear();
    await s.order(10);
    expect(emit.mock.calls.map((c) => c[1])).toEqual(["menu:sold-out"]);
    expect(await s.low()).toMatchObject([{ productId: s.teh, stockQty: 0, soldOut: true }]);
  });

  it("batas per varian, dihapus dengan null; validasi & hak akses", async () => {
    const s = await setup();
    expect((await s.threshold({ productId: s.kue, variantId: s.kueS, lowStockThreshold: 4 })).body.data.lowStock).toBe(true);
    expect(await s.low()).toMatchObject([{ variantId: s.kueS, variantName: "S" }]);
    expect((await s.threshold({ productId: s.kue, variantId: s.kueS, lowStockThreshold: null })).status).toBe(200);
    expect(await s.low()).toEqual([]);
    for (const lowStockThreshold of [0, -1, 1.5, undefined]) {
      expect((await s.threshold({ productId: s.teh, lowStockThreshold })).status).toBe(400);
    }
    expect((await s.threshold({ productId: s.teh, variantId: s.kueS, lowStockThreshold: 1 })).status).toBe(404);
    expect((await s.cashier.put(`${s.O}/stock/threshold`).send({ productId: s.teh, lowStockThreshold: 1 })).status).toBe(403);
  });

  it("paket bukan Pro: stok tetap jalan, peringatan mati, batas tersimpan", async () => {
    const s = await setup("BASIC");
    expect((await s.order(6)).status).toBe(201);
    expect(s.lowEvents()).toEqual([]);
    const row = (await s.owner.get(`${s.O}/stock`)).body.data.find((r: any) => r.productId === s.teh);
    expect(row).toMatchObject({ stockQty: 4, lowStock: false, lowStockThreshold: null });
    for (const res of [
      await s.owner.get(`${s.O}/stock?low=true`),
      await s.threshold({ productId: s.teh, lowStockThreshold: 2 }),
      await s.owner.get(`${s.O}/reports/stock`),
      await s.owner.get(`${s.O}/reports/stock.csv`),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("plan_feature_unavailable");
    }
    await setPlan(s.businessId, "PRO");
    expect(await s.low()).toMatchObject([{ productId: s.teh, lowStockThreshold: 5 }]);
  });
});

describe("laporan mutasi stok", () => {
  const at = (iso: string) => ({ createdAt: new Date(iso) });

  // Tanggal WIB: 1 Des stok awal 10, 2 Des (00.30 WIB = 1 Des UTC) masuk 5, 2 Des jual 3 & batal 1 order,
  // 3 Des terbuang 2, 4 Des koreksi jadi 7.
  const history = async (s: Awaited<ReturnType<typeof setup>>) => {
    const stamp = async (iso: string) => {
      const last = await prisma.stockMovement.findFirstOrThrow({ where: { productId: s.teh }, orderBy: { createdAt: "desc" } });
      await prisma.stockMovement.update({ where: { id: last.id }, data: at(iso) });
    };
    await prisma.stockMovement.updateMany({ data: at("2026-12-01T03:00:00Z") });
    await s.move({ type: "RESTOCK", productId: s.teh, quantity: 5 });
    await stamp("2026-12-01T17:30:00Z");
    await s.order(3);
    await stamp("2026-12-02T03:00:00Z");
    const cancelled = (await s.order(2)).body.data.id;
    await stamp("2026-12-02T04:00:00Z");
    await s.owner.post(`${s.O}/orders/${cancelled}/cancel`).send({ reason: "Tidak jadi" });
    await stamp("2026-12-02T05:00:00Z");
    await s.move({ type: "WASTE", productId: s.teh, quantity: 2, reason: "Botol pecah" });
    await stamp("2026-12-03T03:00:00Z");
    await s.move({ type: "CORRECTION", productId: s.teh, quantity: 7, reason: "Stok opname" });
    await stamp("2026-12-04T03:00:00Z");
  };
  const report = async (s: Awaited<ReturnType<typeof setup>>, from: string, to: string) =>
    (await s.owner.get(`${s.O}/reports/stock?from=${from}&to=${to}`)).body.data;

  it("awal + mutasi = akhir, menurut tanggal zona waktu outlet; hari berurutan bersambung", async () => {
    const s = await setup();
    await history(s);
    const teh = async (from: string, to = from) => {
      const row = (await report(s, from, to)).items.find((i: any) => i.productId === s.teh);
      const { opening, restock, sold, returned, waste, correction, closing } = row;
      expect(opening + restock - sold + returned - waste + correction).toBe(closing);
      return [opening, restock, sold, returned, waste, correction, closing];
    };
    expect(await teh("2026-12-01")).toEqual([0, 0, 0, 0, 0, 10, 10]);
    expect(await teh("2026-12-02")).toEqual([10, 5, 5, 2, 0, 0, 12]);
    expect(await teh("2026-12-03")).toEqual([12, 0, 0, 0, 2, 0, 10]);
    expect(await teh("2026-12-04")).toEqual([10, 0, 0, 0, 0, -3, 7]);
    expect(await teh("2026-12-01", "2026-12-04")).toEqual([0, 5, 5, 2, 2, 7, 7]);
    expect(await teh("2026-11-30")).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });

  it("hanya barang yang dilacak atau berubah di rentang itu; CSV; hak akses", async () => {
    const s = await setup();
    await history(s);
    await s.owner.put(`${s.O}/stock/tracking`).send({ productId: s.teh, trackStock: false });
    const names = async (day: string) =>
      (await report(s, day, day)).items.map((i: any) => [i.productName, i.variantName]);
    expect(await names("2026-12-03")).toEqual([["Kue", "S"], ["Teh", null]]);
    expect(await names("2026-12-05")).toEqual([["Kue", "S"]]);

    const csv = await s.owner.get(`${s.O}/reports/stock.csv?from=2026-12-02&to=2026-12-02`);
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.headers["content-disposition"]).toContain("stok-2026-12-02-sd-2026-12-02.csv");
    expect(csv.text.startsWith("\uFEFFProduk,Varian,SKU,Stok Awal")).toBe(true);
    expect(csv.text).toContain("Teh,,TEH-1,10,5,5,2,0,0,12\r\n");
    expect((await s.cashier.get(`${s.O}/reports/stock`)).status).toBe(403);
    expect((await s.owner.get(`${s.O}/reports/stock?from=2026-12-05&to=2026-12-01`)).status).toBe(400);
  });
});
