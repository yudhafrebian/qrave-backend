import { prisma } from "../src/config/prisma";
import { addOutletMember, createUser, openShift, resetDbWithPlans, setPlan } from "./helpers/db";
import { agent, loginAs } from "./helpers/http";

beforeEach(resetDbWithPlans);
afterAll(() => prisma.$disconnect());

// Outlet BASIC dengan PB1 10% (ADDED): Kopi 20.000, Teh 10.000. Shift sudah buka.
const setup = async () => {
  await createUser({ email: "owner@test.com" });
  const { agent: owner } = await loginAs("owner@test.com");
  const businessId = (await owner.post("/api/v1/businesses").send({ name: "Kopi Senja" })).body.data.id as string;
  await setPlan(businessId, "BASIC");
  const B = `/api/v1/businesses/${businessId}`;
  const outletId = (await owner.post(`${B}/outlets`).send({ name: "Pusat", code: "PST" })).body.data.id as string;
  await openShift(outletId);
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
  await manager.put(`${O}/charge-setting`).send({ tax: { mode: "ADDED", name: "PB1", rate: 10 }, serviceCharge: { mode: "NONE" } });
  const kopi = (await owner.post(`${B}/products`).send({ name: "Kopi" })).body.data;
  const teh = (await owner.post(`${B}/products`).send({ name: "Teh" })).body.data;
  await manager.put(`${O}/products/${kopi.id}/price`).send({ price: 20000 });
  await manager.put(`${O}/products/${teh.id}/price`).send({ price: 10000 });
  const table = (await manager.post(`${O}/tables`).send({ name: "Meja 1" })).body.data;

  const posOrder = async (items: { productId: string; quantity: number }[]) => {
    const res = await cashier.post(`${O}/orders`).send({ orderType: "DINE_IN", tableId: table.id, items });
    expect(res.status).toBe(201);
    return res.body.data;
  };
  const addItems = (orderId: string, items: object[], who = cashier) =>
    who.post(`${O}/orders/${orderId}/items`).send({ items });
  const discount = (orderId: string, body: object, who = manager) =>
    who.put(`${O}/orders/${orderId}/discount`).send(body);
  const payCash = (orderId: string, cashReceived: number) =>
    cashier.post(`${O}/orders/${orderId}/payments`).send({ method: "CASH", cashReceived });
  const tickets = (orderId: string) =>
    prisma.kitchenTicket.findMany({
      where: { orderId },
      orderBy: { createdAt: "asc" },
      include: { items: { include: { orderItem: { select: { productName: true } } } } },
    });

  return { owner, manager, cashier, kitchen, O, table, kopi, teh, posOrder, addItems, discount, payCash, tickets };
};

describe("tambah item (open bill)", () => {
  it("total dihitung ulang; dapur mendapat tiket baru berisi tambahan saja; order SIAP kembali dibuat", async () => {
    const s = await setup();
    const order = await s.posOrder([{ productId: s.kopi.id, quantity: 1 }]);
    expect(order.total).toBe("22000");
    await prisma.order.update({ where: { id: order.id }, data: { status: "SERVED" } });

    const res = await s.addItems(order.id, [{ productId: s.teh.id, quantity: 2, notes: "Tambahan" }]);
    expect(res.status).toBe(200);
    // Kopi 20.000 + Teh 2 x 10.000 = 40.000; PB1 4.000 → 44.000
    expect(res.body.data).toMatchObject({ subtotal: "40000", taxAmount: "4000", total: "44000", status: "IN_PREPARATION" });
    expect(res.body.data.items.map((i: any) => [i.productName, i.quantity])).toEqual([["Kopi", 1], ["Teh", 2]]);

    const t = await s.tickets(order.id);
    expect(t).toHaveLength(2);
    expect(t[1]!.items.map((i) => [i.orderItem.productName, i.quantity])).toEqual([["Teh", 2]]);
    expect(await prisma.auditLog.count({ where: { action: "order.add-items" } })).toBe(1);

    expect((await s.payCash(order.id, 44000)).status).toBe(201);
  });

  it("Idempotency-Key: dikirim ulang tidak menambah dua kali", async () => {
    const s = await setup();
    const order = await s.posOrder([{ productId: s.kopi.id, quantity: 1 }]);
    const send = () =>
      s.cashier.post(`${s.O}/orders/${order.id}/items`).set("Idempotency-Key", "add-items-0001").send({ items: [{ productId: s.teh.id, quantity: 1 }] });
    const first = await send();
    const again = await send();
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect(again.body).toEqual(first.body);
    expect(await prisma.orderItem.count({ where: { orderId: order.id } })).toBe(2);
  });

  it("ditolak: order lunas / batal, menu habis, dapur 403", async () => {
    const s = await setup();
    const paid = await s.posOrder([{ productId: s.kopi.id, quantity: 1 }]);
    await s.payCash(paid.id, 22000);
    const r1 = await s.addItems(paid.id, [{ productId: s.teh.id, quantity: 1 }]);
    expect(r1.status).toBe(409);
    expect(r1.body.error.code).toBe("order_already_paid");

    const cancelled = await s.posOrder([{ productId: s.kopi.id, quantity: 1 }]);
    await s.cashier.post(`${s.O}/orders/${cancelled.id}/cancel`).send({ reason: "Batal pesan" });
    expect((await s.addItems(cancelled.id, [{ productId: s.teh.id, quantity: 1 }])).body.error.code).toBe("order_not_editable");

    const open = await s.posOrder([{ productId: s.kopi.id, quantity: 1 }]);
    await s.cashier.put(`${s.O}/products/${s.teh.id}/sold-out`).send({ soldOut: true });
    const soldOut = await s.addItems(open.id, [{ productId: s.teh.id, quantity: 1 }]);
    expect(soldOut.status).toBe(400);
    expect(soldOut.body.error.fields).toEqual({ "items.0.productId": ["sold_out"] });
    expect((await s.addItems(open.id, [{ productId: s.kopi.id, quantity: 1 }], s.kitchen)).status).toBe(403);
    expect((await s.addItems(open.id, [])).status).toBe(400);
  });

  it("order QR belum dibayar: tambahan tanpa tiket; saat lunas tiket berisi semua item kecuali yang dihapus", async () => {
    const s = await setup();
    const qr = (
      await agent()
        .post(`/api/v1/public/tables/${s.table.qrToken}/orders`)
        .send({ items: [{ productId: s.kopi.id, quantity: 1 }, { productId: s.teh.id, quantity: 1 }] })
    ).body.data;
    const res = await s.addItems(qr.id, [{ productId: s.kopi.id, quantity: 1 }]);
    expect(res.status).toBe(200);
    expect(await prisma.kitchenTicket.count()).toBe(0);

    // Teh dihapus sebelum bayar → tidak boleh ikut ke dapur.
    const teh = qr.items.find((i: any) => i.productName === "Teh");
    await s.cashier.post(`${s.O}/orders/${qr.id}/void-items`).send({ reason: "Teh habis", itemIds: [teh.id] });
    const total = (await s.cashier.get(`${s.O}/orders/${qr.id}`)).body.data.total;
    expect(total).toBe("44000");
    expect((await s.payCash(qr.id, 44000)).status).toBe(201);

    const t = await s.tickets(qr.id);
    expect(t).toHaveLength(1);
    expect(t[0]!.items.map((i) => i.orderItem.productName)).toEqual(["Kopi", "Kopi"]);
  });
});

describe("diskon manual", () => {
  it("persen: pajak dari subtotal - diskon; ikut menyesuaikan saat item ditambah; tampil di struk", async () => {
    const s = await setup();
    const order = await s.posOrder([{ productId: s.kopi.id, quantity: 1 }, { productId: s.teh.id, quantity: 1 }]);

    expect((await s.discount(order.id, { type: "PERCENT", value: 10, reason: "Pelanggan tetap" }, s.cashier)).status).toBe(403);
    const res = await s.discount(order.id, { type: "PERCENT", value: 10, reason: "Pelanggan tetap" });
    expect(res.status).toBe(200);
    // 30.000 - 3.000 = 27.000; PB1 2.700 → 29.700
    expect(res.body.data).toMatchObject({
      subtotal: "30000",
      discountType: "PERCENT",
      discountRate: "10",
      discountAmount: "3000",
      discountReason: "Pelanggan tetap",
      taxAmount: "2700",
      total: "29700",
    });

    // Tambah Kopi → subtotal 50.000, diskon 10% = 5.000, PB1 4.500 → 49.500
    const added = await s.addItems(order.id, [{ productId: s.kopi.id, quantity: 1 }]);
    expect(added.body.data).toMatchObject({ subtotal: "50000", discountAmount: "5000", taxAmount: "4500", total: "49500" });

    await s.payCash(order.id, 49500);
    const receipt = (await s.cashier.post(`${s.O}/orders/${order.id}/receipt`)).body.data;
    expect(receipt.totals.discount).toEqual({ type: "PERCENT", rate: "10", reason: "Pelanggan tetap" });
    expect(receipt.text.split("\n").find((l: string) => l.startsWith("Diskon"))).toMatch(/^Diskon 10%\s+-5\.000$/);
    expect(await prisma.auditLog.count({ where: { action: "order.discount" } })).toBe(1);
  });

  it("nominal: tidak boleh melebihi subtotal; hapus diskon; refund tunai memakai diskon yang sama", async () => {
    const s = await setup();
    const order = await s.posOrder([{ productId: s.kopi.id, quantity: 1 }, { productId: s.teh.id, quantity: 1 }]);

    const tooBig = await s.discount(order.id, { type: "AMOUNT", value: 30001, reason: "Coba" });
    expect(tooBig.status).toBe(400);
    expect(tooBig.body.error.code).toBe("discount_exceeds_subtotal");
    expect((await s.discount(order.id, { type: "PERCENT", value: 101, reason: "Coba" })).status).toBe(400);

    expect((await s.discount(order.id, { type: "AMOUNT", value: 5000, reason: "Promo" })).body.data).toMatchObject({
      discountType: "AMOUNT",
      discountRate: null,
      discountAmount: "5000",
      total: "27500",
    });
    const removed = await s.manager.delete(`${s.O}/orders/${order.id}/discount`);
    expect(removed.body.data).toMatchObject({ discountType: null, discountAmount: "0", total: "33000" });
    expect(await prisma.auditLog.count({ where: { action: "order.discount-remove" } })).toBe(1);

    // Diskon persen lalu lunas, lalu Teh direfund tunai:
    // sebelum 29.700; sisa Kopi 20.000 - 10% = 18.000 + PB1 1.800 = 19.800 → refund 9.900
    await s.discount(order.id, { type: "PERCENT", value: 10, reason: "Pelanggan tetap" });
    await s.payCash(order.id, 29700);
    const r = await s.discount(order.id, { type: "PERCENT", value: 20, reason: "Telat" });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe("order_already_paid");
    const teh = order.items.find((i: any) => i.productName === "Teh");
    const refund = await s.manager.post(`${s.O}/orders/${order.id}/cash-refunds`).send({ reason: "Teh habis", itemIds: [teh.id] });
    expect(refund.body.data.refund.amount).toBe("9900");
  });
});
