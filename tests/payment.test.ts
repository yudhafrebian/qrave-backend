import { prisma } from "../src/config/prisma";
import { addOutletMember, createUser, openShift, resetDbWithPlans, setPlan } from "./helpers/db";
import { agent, loginAs } from "./helpers/http";

beforeEach(resetDbWithPlans);
afterAll(() => prisma.$disconnect());

// Outlet dengan 1 produk (Kopi 20.000, tanpa pajak) + meja + manager/kasir/dapur.
const setup = async () => {
  await createUser({ email: "owner@test.com" });
  const { agent: owner } = await loginAs("owner@test.com");
  const biz = await owner.post("/api/v1/businesses").send({ name: "Kopi Senja" });
  const businessId = biz.body.data.id as string;
  await setPlan(businessId, "PRO");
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

  const kopi = (await owner.post(`${B}/products`).send({ name: "Kopi" })).body.data;
  await manager.put(`${O}/products/${kopi.id}/price`).send({ price: 20000 });
  const table = (await manager.post(`${O}/tables`).send({ name: "Meja 1" })).body.data;

  // 2 x 20.000 = 40.000
  const items = [{ productId: kopi.id, quantity: 2 }];
  const posOrder = async () => (await cashier.post(`${O}/orders`).send({ orderType: "TAKEAWAY", items })).body.data;
  const qrOrder = async () =>
    (await agent().post(`/api/v1/public/tables/${table.qrToken}/orders`).send({ items })).body.data;

  return { owner, manager, cashier, kitchen, outletId, O, posOrder, qrOrder };
};

type Setup = Awaited<ReturnType<typeof setup>>;
const pay = (who: Setup["cashier"], s: Setup, orderId: string, body: Record<string, unknown>) =>
  who.post(`${s.O}/orders/${orderId}/payments`).send(body);

describe("catat pembayaran", () => {
  it("tunai: kembalian dihitung server, order POS tetap PLACED", async () => {
    const s = await setup();
    const order = await s.posOrder();

    const res = await pay(s.cashier, s, order.id, { method: "CASH", cashReceived: 50000 });
    expect(res.status).toBe(201);
    expect(res.body.data.payment).toMatchObject({
      method: "CASH",
      status: "PAID",
      amount: "40000",
      cashReceived: "50000",
      changeAmount: "10000",
    });
    expect(res.body.data.payment.paidAt).not.toBeNull();
    expect(res.body.data.order.status).toBe("PLACED");

    // Sekarang order boleh diselesaikan (aturan order_unpaid dari P4).
    const path = `${s.O}/orders/${order.id}/status`;
    for (const status of ["IN_PREPARATION", "READY"]) await s.cashier.patch(path).send({ status });
    expect((await s.cashier.patch(path).send({ status: "COMPLETED" })).status).toBe(200);
  });

  it("order QR (PENDING_PAYMENT) dibayar di kasir → PLACED", async () => {
    const s = await setup();
    const order = await s.qrOrder();
    expect(order.status).toBe("PENDING_PAYMENT");

    const res = await pay(s.cashier, s, order.id, { method: "QRIS", notes: "QRIS statis kasir" });
    expect(res.status).toBe(201);
    expect(res.body.data.payment).toMatchObject({ method: "QRIS", cashReceived: null, changeAmount: null });
    expect(res.body.data.order.status).toBe("PLACED");

    const detail = await s.cashier.get(`${s.O}/orders/${order.id}`);
    expect(detail.body.data.status).toBe("PLACED");
    expect(detail.body.data.payments).toHaveLength(1);
  });

  it("validasi: uang kurang, CASH tanpa cashReceived, non-tunai dengan cashReceived", async () => {
    const s = await setup();
    const order = await s.posOrder();

    const short = await pay(s.cashier, s, order.id, { method: "CASH", cashReceived: 39999 });
    expect(short.status).toBe(400);
    expect(short.body.error.code).toBe("insufficient_cash");

    expect((await pay(s.cashier, s, order.id, { method: "CASH" })).status).toBe(400);
    expect((await pay(s.cashier, s, order.id, { method: "DEBIT_CARD", cashReceived: 40000 })).status).toBe(400);
    expect((await pay(s.cashier, s, order.id, { method: "VIRTUAL_ACCOUNT" })).status).toBe(400);
  });

  it("order sudah lunas → 409; order dibatalkan → 409", async () => {
    const s = await setup();
    const order = await s.posOrder();
    await pay(s.cashier, s, order.id, { method: "CASH", cashReceived: 40000 });
    const again = await pay(s.cashier, s, order.id, { method: "CASH", cashReceived: 40000 });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("order_already_paid");

    const cancelled = await s.posOrder();
    await s.cashier.post(`${s.O}/orders/${cancelled.id}/cancel`).send({ reason: "Batal" });
    const res = await pay(s.cashier, s, cancelled.id, { method: "CASH", cashReceived: 40000 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("order_not_payable");
  });

  it("dua pembayaran bersamaan → hanya satu yang tercatat", async () => {
    const s = await setup();
    const order = await s.posOrder();
    const results = await Promise.all([
      pay(s.cashier, s, order.id, { method: "CASH", cashReceived: 40000 }),
      pay(s.manager, s, order.id, { method: "DEBIT_CARD" }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await prisma.payment.count({ where: { orderId: order.id, status: "PAID" } })).toBe(1);
  });

  it("KITCHEN_STAFF tidak boleh mencatat pembayaran", async () => {
    const s = await setup();
    const order = await s.posOrder();
    expect((await pay(s.kitchen, s, order.id, { method: "CASH", cashReceived: 40000 })).status).toBe(403);
  });
});

describe("refund", () => {
  it("MANAGER refund → payment REFUNDED, order CANCELLED; kasir tidak boleh; tidak bisa dua kali", async () => {
    const s = await setup();
    const order = await s.posOrder();
    const paid = await pay(s.cashier, s, order.id, { method: "CASH", cashReceived: 50000 });
    const path = `${s.O}/payments/${paid.body.data.payment.id}/refund`;

    expect((await s.cashier.post(path).send({ reason: "Salah input" })).status).toBe(403);

    const res = await s.manager.post(path).send({ reason: "Pelanggan komplain" });
    expect(res.status).toBe(200);
    expect(res.body.data.payment.status).toBe("REFUNDED");
    expect(res.body.data.order.status).toBe("CANCELLED");

    const detail = await s.manager.get(`${s.O}/orders/${order.id}`);
    expect(detail.body.data.status).toBe("CANCELLED");
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "payment.refund" } });
    expect(log.description).toBe("Pelanggan komplain");

    const again = await s.manager.post(path).send({ reason: "Lagi" });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("payment_not_refundable");
  });

  it("order yang sudah COMPLETED tetap bisa di-refund", async () => {
    const s = await setup();
    const order = await s.posOrder();
    const paid = await pay(s.cashier, s, order.id, { method: "CASH", cashReceived: 40000 });
    for (const status of ["IN_PREPARATION", "READY", "COMPLETED"]) {
      await s.cashier.patch(`${s.O}/orders/${order.id}/status`).send({ status });
    }
    const res = await s.manager.post(`${s.O}/payments/${paid.body.data.payment.id}/refund`).send({ reason: "Basi" });
    expect(res.body.data.order.status).toBe("CANCELLED");
  });

  it("payment outlet lain → 404", async () => {
    const s = await setup();
    const order = await s.posOrder();
    const paid = await pay(s.cashier, s, order.id, { method: "CASH", cashReceived: 40000 });
    const bizId = (await prisma.outlet.findUniqueOrThrow({ where: { id: s.outletId } })).businessId;
    const other = await s.owner.post(`/api/v1/businesses/${bizId}/outlets`).send({ name: "Dua", code: "DUA" });
    const res = await s.owner.post(`/api/v1/outlets/${other.body.data.id}/payments/${paid.body.data.payment.id}/refund`).send({ reason: "Coba" });
    expect(res.status).toBe(404);
  });
});
