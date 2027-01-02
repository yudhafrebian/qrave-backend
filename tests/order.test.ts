import { prisma } from "../src/config/prisma";
import { businessDate } from "../src/lib/counter";
import { addOutletMember, createUser, resetDbWithPlans, setPlan } from "./helpers/db";
import { agent, loginAs } from "./helpers/http";

beforeEach(resetDbWithPlans);
afterAll(() => prisma.$disconnect());

// Outlet siap jualan:
// - Kopi Susu 20.000 + modifier "Gula" wajib pilih 1 (Normal 0 / Extra 2.000)
// - Latte bervarian: Regular 25.000, Large 30.000
// - Teh: ada di katalog tapi TIDAK dijual di outlet
// - Service 5% ADDED, PB1 10% ADDED
// - Meja 1
const setup = async () => {
  await createUser({ email: "owner@test.com" });
  const { agent: owner } = await loginAs("owner@test.com");
  const biz = await owner.post("/api/v1/businesses").send({ name: "Kopi Senja" });
  const businessId = biz.body.data.id as string;
  await setPlan(businessId, "PRO");
  const B = `/api/v1/businesses/${businessId}`;
  const outlet = await owner.post(`${B}/outlets`).send({ name: "Pusat", code: "PST" });
  const outletId = outlet.body.data.id as string;
  const O = `/api/v1/outlets/${outletId}`;

  for (const [email, role] of [
    ["manager@test.com", "MANAGER"],
    ["cashier@test.com", "CASHIER"],
    ["kitchen@test.com", "KITCHEN_STAFF"],
  ] as const) {
    const u = await createUser({ email, name: role });
    await addOutletMember(outletId, u.id, role);
  }
  const { agent: manager } = await loginAs("manager@test.com");
  const { agent: cashier } = await loginAs("cashier@test.com");
  const { agent: kitchen } = await loginAs("kitchen@test.com");

  const kopi = (await owner.post(`${B}/products`).send({ name: "Kopi Susu" })).body.data;
  const gula = (await owner.post(`${B}/modifier-groups`).send({ name: "Gula", minSelection: 1, maxSelection: 1 })).body.data;
  const normal = (await owner.post(`${B}/modifier-groups/${gula.id}/options`).send({ name: "Normal" })).body.data;
  const extra = (await owner.post(`${B}/modifier-groups/${gula.id}/options`).send({ name: "Extra", priceAdjustment: 2000 })).body.data;
  await owner.put(`${B}/products/${kopi.id}/modifier-groups`).send({ modifierGroupIds: [gula.id] });
  await manager.put(`${O}/products/${kopi.id}/price`).send({ price: 20000 });

  const latte = (await owner.post(`${B}/products`).send({ name: "Latte" })).body.data;
  const regular = (await owner.post(`${B}/products/${latte.id}/variants`).send({ name: "Regular" })).body.data;
  const large = (await owner.post(`${B}/products/${latte.id}/variants`).send({ name: "Large" })).body.data;
  await manager.put(`${O}/products/${latte.id}/price`).send({ price: 0 });
  await manager.put(`${O}/variants/${regular.id}/price`).send({ price: 25000 });
  await manager.put(`${O}/variants/${large.id}/price`).send({ price: 30000 });

  const teh = (await owner.post(`${B}/products`).send({ name: "Teh" })).body.data;

  await manager.put(`${O}/charge-setting`).send({
    tax: { mode: "ADDED", name: "PB1", rate: 10 },
    serviceCharge: { mode: "ADDED", name: "Service", rate: 5 },
  });
  const table = (await manager.post(`${O}/tables`).send({ name: "Meja 1" })).body.data;

  return { owner, manager, cashier, kitchen, businessId, outletId, B, O, kopi, normal, extra, latte, regular, large, teh, table };
};

type Setup = Awaited<ReturnType<typeof setup>>;

// 2x Kopi Susu (Extra) + 1x Latte Large = 2x22.000 + 30.000 = 74.000
const basicItems = (s: Setup) => [
  { productId: s.kopi.id, quantity: 2, modifierOptionIds: [s.extra.id], notes: "Less ice" },
  { productId: s.latte.id, variantId: s.large.id, quantity: 1 },
];

const posOrder = (s: Setup, body: Record<string, unknown> = {}) =>
  s.cashier.post(`${s.O}/orders`).send({ orderType: "DINE_IN", tableId: s.table.id, items: basicItems(s), ...body });

const markPaid = (s: Setup, order: { id: string; total: string }) =>
  prisma.payment.create({
    data: { outletId: s.outletId, orderId: order.id, method: "CASH", status: "PAID", amount: order.total, paidAt: new Date() },
  });

describe("order POS", () => {
  it("menghitung harga, menyimpan snapshot, langsung PLACED, nomor berurutan", async () => {
    const s = await setup();
    const res = await posOrder(s);
    expect(res.status).toBe(201);

    const order = res.body.data;
    const ymd = businessDate("Asia/Jakarta").replaceAll("-", "").slice(2);
    expect(order).toMatchObject({
      orderNumber: `ORD-${ymd}-0001`,
      status: "PLACED",
      source: "POS",
      orderType: "DINE_IN",
      subtotal: "74000",
      serviceChargeMode: "ADDED",
      serviceChargeAmount: "3700", // 5% x 74.000
      taxName: "PB1",
      taxAmount: "7770", // 10% x (74.000 + 3.700)
      total: "85470",
      table: { id: s.table.id, name: "Meja 1" },
      createdBy: { name: "CASHIER" },
    });
    expect(order.items[0]).toMatchObject({ productName: "Kopi Susu", quantity: 2, unitPrice: "22000", subtotal: "44000", notes: "Less ice" });
    expect(order.items[0].modifiers).toEqual([expect.objectContaining({ name: "Extra", priceAdjustment: "2000" })]);
    expect(order.items[1]).toMatchObject({ productName: "Latte", variantName: "Large", unitPrice: "30000" });

    // Snapshot: ubah nama produk tidak mengubah order lama.
    await s.owner.patch(`${s.B}/products/${s.kopi.id}`).send({ name: "Kopi Susu Baru" });
    const again = await s.cashier.get(`${s.O}/orders/${order.id}`);
    expect(again.body.data.items[0].productName).toBe("Kopi Susu");

    const second = await posOrder(s, { orderType: "TAKEAWAY", tableId: undefined });
    expect(second.body.data.orderNumber).toBe(`ORD-${ymd}-0002`);
  });

  it("semua item yang tidak valid dilaporkan sekaligus (400)", async () => {
    const s = await setup();
    const res = await posOrder(s, {
      items: [
        { productId: s.teh.id, quantity: 1 }, // tidak dijual di outlet
        { productId: s.latte.id, quantity: 1 }, // varian wajib
        { productId: s.kopi.id, variantId: s.large.id, quantity: 1, modifierOptionIds: [s.normal.id] }, // tidak bervarian
        { productId: s.kopi.id, quantity: 1 }, // modifier Gula wajib
        { productId: s.kopi.id, quantity: 1, modifierOptionIds: [s.normal.id, s.extra.id] }, // max 1
      ],
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("invalid_order_items");
    expect(res.body.error.fields).toEqual({
      "items.0.productId": ["not_available"],
      "items.1.variantId": ["required"],
      "items.2.variantId": ["not_allowed"],
      "items.3.modifierOptionIds": ["selection_out_of_range:Gula:1-1"],
      "items.4.modifierOptionIds": ["selection_out_of_range:Gula:1-1"],
    });
  });

  it("TAKEAWAY dengan meja → 400; meja outlet lain → 400", async () => {
    const s = await setup();
    expect((await posOrder(s, { orderType: "TAKEAWAY" })).status).toBe(400);

    const other = await s.owner.post(`${s.B}/outlets`).send({ name: "Dua", code: "DUA" });
    const otherTable = await s.owner.post(`/api/v1/outlets/${other.body.data.id}/tables`).send({ name: "Meja X" });
    const res = await posOrder(s, { tableId: otherTable.body.data.id });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("invalid_reference");
  });

  it("KITCHEN_STAFF tidak boleh membuat order, tapi boleh melihat", async () => {
    const s = await setup();
    await posOrder(s);
    expect((await s.kitchen.post(`${s.O}/orders`).send({ orderType: "TAKEAWAY", items: basicItems(s) })).status).toBe(403);

    const list = await s.kitchen.get(`${s.O}/orders?status=PLACED`);
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.meta.total).toBe(1);
  });

  it("daftar order bisa dicari dengan sebagian nomor order, digabung filter lain", async () => {
    const s = await setup();
    const first = (await posOrder(s)).body.data;
    const second = (await posOrder(s)).body.data;
    const search = async (q: string) => {
      const res = await s.cashier.get(`${s.O}/orders?${q}`);
      expect(res.status).toBe(200);
      expect(res.body.meta.total).toBe(res.body.data.length);
      return res.body.data.map((o: any) => o.id);
    };

    expect(await search(`search=${first.orderNumber}`)).toEqual([first.id]);
    expect(await search(`search=${second.orderNumber.toLowerCase()}`)).toEqual([second.id]);
    expect(await search(`search=${second.orderNumber.slice(-4)}`)).toEqual([second.id]);
    expect(await search(`search=${first.orderNumber}&status=CANCELLED`)).toEqual([]);
    expect(await search("search=tidak-ada")).toEqual([]);
    expect((await s.cashier.get(`${s.O}/orders?search=`)).status).toBe(400);

    // Nomor order outlet lain tidak ikut terbaca.
    const other = await s.owner.post(`${s.B}/outlets`).send({ name: "Dua", code: "DUA" });
    const res = await s.owner.get(`/api/v1/outlets/${other.body.data.id}/orders?search=${first.orderNumber}`);
    expect(res.body.data).toEqual([]);
  });
});

describe("order QR (publik)", () => {
  it("pelanggan order tanpa login → PENDING_PAYMENT di meja dari token", async () => {
    const s = await setup();
    const res = await agent()
      .post(`/api/v1/public/tables/${s.table.qrToken}/orders`)
      .send({ customerName: "Budi", items: basicItems(s) });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      status: "PENDING_PAYMENT",
      source: "QR",
      orderType: "DINE_IN",
      customerName: "Budi",
      total: "85470",
      table: { id: s.table.id },
      createdBy: null,
    });

    // Pelanggan bisa melihat order-nya lewat token yang sama.
    const view = await agent().get(`/api/v1/public/tables/${s.table.qrToken}/orders/${res.body.data.id}`);
    expect(view.status).toBe(200);
    expect(view.body.data.createdBy).toBeUndefined();

    // Token meja lain tidak bisa melihat order ini.
    const t2 = (await s.manager.post(`${s.O}/tables`).send({ name: "Meja 2" })).body.data;
    expect((await agent().get(`/api/v1/public/tables/${t2.qrToken}/orders/${res.body.data.id}`)).status).toBe(404);
  });

  it("meja nonaktif → 404", async () => {
    const s = await setup();
    await s.manager.patch(`${s.O}/tables/${s.table.id}`).send({ active: false });
    const res = await agent().post(`/api/v1/public/tables/${s.table.qrToken}/orders`).send({ items: basicItems(s) });
    expect(res.status).toBe(404);
  });
});

describe("status order", () => {
  it("PLACED → IN_PREPARATION → READY → SERVED; lompat mundur → 409", async () => {
    const s = await setup();
    const order = (await posOrder(s)).body.data;
    const path = `${s.O}/orders/${order.id}/status`;

    expect((await s.kitchen.patch(path).send({ status: "IN_PREPARATION" })).status).toBe(200);
    expect((await s.kitchen.patch(path).send({ status: "READY" })).status).toBe(200);
    const served = await s.cashier.patch(path).send({ status: "SERVED" });
    expect(served.body.data.status).toBe("SERVED");

    const back = await s.cashier.patch(path).send({ status: "READY" });
    expect(back.status).toBe(409);
    expect(back.body.error.code).toBe("invalid_status_transition");
  });

  it("COMPLETED hanya bila sudah lunas", async () => {
    const s = await setup();
    const order = (await posOrder(s)).body.data;
    const path = `${s.O}/orders/${order.id}/status`;
    for (const status of ["IN_PREPARATION", "READY", "SERVED"]) await s.cashier.patch(path).send({ status });

    const unpaid = await s.cashier.patch(path).send({ status: "COMPLETED" });
    expect(unpaid.status).toBe(409);
    expect(unpaid.body.error.code).toBe("order_unpaid");

    await markPaid(s, order);
    expect((await s.cashier.patch(path).send({ status: "COMPLETED" })).status).toBe(200);
  });

  it("PLACED / CANCELLED tidak bisa di-set manual → 400", async () => {
    const s = await setup();
    const order = (await posOrder(s)).body.data;
    expect((await s.cashier.patch(`${s.O}/orders/${order.id}/status`).send({ status: "CANCELLED" })).status).toBe(400);
  });
});

describe("cancel order", () => {
  const cancel = (who: Setup["cashier"], s: Setup, orderId: string) =>
    who.post(`${s.O}/orders/${orderId}/cancel`).send({ reason: "Pelanggan batal" });

  it("kasir boleh membatalkan PLACED; IN_PREPARATION butuh MANAGER", async () => {
    const s = await setup();
    const a = (await posOrder(s)).body.data;
    const res = await cancel(s.cashier, s, a.id);
    expect(res.body.data.status).toBe("CANCELLED");
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "order.cancel" } });
    expect(log.description).toBe("Pelanggan batal");

    const b = (await posOrder(s)).body.data;
    await s.kitchen.patch(`${s.O}/orders/${b.id}/status`).send({ status: "IN_PREPARATION" });
    expect((await cancel(s.cashier, s, b.id)).status).toBe(403);
    expect((await cancel(s.manager, s, b.id)).status).toBe(200);
  });

  it("order sudah dibayar → 409 order_paid; order selesai → 409", async () => {
    const s = await setup();
    const order = (await posOrder(s)).body.data;
    await markPaid(s, order);
    const paid = await cancel(s.cashier, s, order.id);
    expect(paid.status).toBe(409);
    expect(paid.body.error.code).toBe("order_paid");

    const done = (await posOrder(s)).body.data;
    for (const status of ["IN_PREPARATION", "READY"]) await s.cashier.patch(`${s.O}/orders/${done.id}/status`).send({ status });
    expect((await cancel(s.cashier, s, done.id)).body.error.code).toBe("invalid_status_transition");
  });

  it("order outlet lain → 404", async () => {
    const s = await setup();
    const other = await s.owner.post(`${s.B}/outlets`).send({ name: "Dua", code: "DUA" });
    const order = (await posOrder(s)).body.data;
    expect((await s.owner.get(`/api/v1/outlets/${other.body.data.id}/orders/${order.id}`)).status).toBe(404);
  });
});
