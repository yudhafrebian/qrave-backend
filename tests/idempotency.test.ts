import { prisma } from "../src/config/prisma";
import { purgeIdempotencyKeys } from "../src/lib/idempotency";
import { addOutletMember, createUser, openShift, resetDbWithPlans, setPlan } from "./helpers/db";
import { agent, loginAs } from "./helpers/http";

beforeEach(resetDbWithPlans);
afterAll(() => prisma.$disconnect());

// Outlet BASIC: Kopi 20.000, Teh 10.000, satu meja, manager + kasir.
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
  ] as const) {
    const u = await createUser({ email, name: role });
    await addOutletMember(outletId, u.id, role);
  }
  const { agent: manager } = await loginAs("manager@test.com");
  const { agent: cashier } = await loginAs("cashier@test.com");
  const kopi = (await owner.post(`${B}/products`).send({ name: "Kopi" })).body.data;
  const teh = (await owner.post(`${B}/products`).send({ name: "Teh" })).body.data;
  await manager.put(`${O}/products/${kopi.id}/price`).send({ price: 20000 });
  await manager.put(`${O}/products/${teh.id}/price`).send({ price: 10000 });
  const table = (await manager.post(`${O}/tables`).send({ name: "Meja 1" })).body.data;
  const P = `/api/v1/public/tables/${table.qrToken}`;

  const posOrder = (key: string | null, items = [{ productId: kopi.id, quantity: 1 }]) => {
    const req = cashier.post(`${O}/orders`);
    if (key !== null) req.set("Idempotency-Key", key);
    return req.send({ orderType: "TAKEAWAY", items });
  };
  return { manager, cashier, O, P, kopi, teh, posOrder };
};

describe("Idempotency-Key", () => {
  it("order POS dikirim ulang dengan key sama → satu order, respons sama, header replay", async () => {
    const s = await setup();
    const first = await s.posOrder("order-key-0001");
    expect(first.status).toBe(201);
    expect(first.headers["idempotent-replayed"]).toBeUndefined();

    const again = await s.posOrder("order-key-0001");
    expect(again.status).toBe(201);
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect(again.body).toEqual(first.body);

    expect(await prisma.order.count()).toBe(1);
    expect(await prisma.kitchenTicket.count()).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "order.create" } })).toBe(1);

    // Key lain / tanpa key → order baru seperti biasa.
    expect((await s.posOrder("order-key-0002")).status).toBe(201);
    expect((await s.posOrder(null)).status).toBe(201);
    expect(await prisma.order.count()).toBe(3);
  });

  it("dua request paralel dengan key sama → tetap satu order", async () => {
    const s = await setup();
    const [a, b] = await Promise.all([s.posOrder("parallel-key-1"), s.posOrder("parallel-key-1")]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body.data.id).toBe(b.body.data.id);
    expect(await prisma.order.count()).toBe(1);
  });

  it("key sama dengan isi berbeda → 422; key tidak valid → 400", async () => {
    const s = await setup();
    await s.posOrder("order-key-0001");
    const reused = await s.posOrder("order-key-0001", [{ productId: s.teh.id, quantity: 2 }]);
    expect(reused.status).toBe(422);
    expect(reused.body.error.code).toBe("idempotency_key_reused");

    const bad = await s.posOrder("pendek");
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("invalid_idempotency_key");
    expect(await prisma.order.count()).toBe(1);
  });

  it("request gagal tidak disimpan → boleh dicoba lagi dengan key yang sama", async () => {
    const s = await setup();
    const failed = await s.posOrder("retry-key-001", [{ productId: s.kopi.id, quantity: 1 }, { productId: "00000000-0000-4000-8000-000000000000", quantity: 1 }]);
    expect(failed.status).toBe(400);
    expect(await prisma.idempotencyKey.count()).toBe(0);

    const ok = await s.posOrder("retry-key-001");
    expect(ok.status).toBe(201);
    expect(ok.headers["idempotent-replayed"]).toBeUndefined();
  });

  it("pembayaran dikirim ulang → respons yang sama, bukan 409 order_already_paid", async () => {
    const s = await setup();
    const order = (await s.posOrder(null)).body.data;
    const pay = () =>
      s.cashier
        .post(`${s.O}/orders/${order.id}/payments`)
        .set("Idempotency-Key", "pay-key-00001")
        .send({ method: "CASH", cashReceived: 50000 });

    const first = await pay();
    expect(first.status).toBe(201);
    expect(first.body.data.payment).toMatchObject({ amount: "20000", changeAmount: "30000" });
    const again = await pay();
    expect(again.status).toBe(201);
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect(again.body).toEqual(first.body);
    expect(await prisma.payment.count()).toBe(1);

    // Tanpa key tetap dijaga aturan lama.
    const noKey = await s.cashier.post(`${s.O}/orders/${order.id}/payments`).send({ method: "CASH", cashReceived: 50000 });
    expect(noKey.status).toBe(409);
    expect(noKey.body.error.code).toBe("order_already_paid");
  });

  it("refund tunai dikirim ulang → uang tidak keluar dua kali", async () => {
    const s = await setup();
    const order = (await s.posOrder(null, [{ productId: s.kopi.id, quantity: 1 }, { productId: s.teh.id, quantity: 1 }])).body.data;
    await s.cashier.post(`${s.O}/orders/${order.id}/payments`).send({ method: "CASH", cashReceived: 30000 });
    const teh = order.items.find((i: any) => i.productName === "Teh");
    const refund = () =>
      s.manager
        .post(`${s.O}/orders/${order.id}/cash-refunds`)
        .set("Idempotency-Key", "refund-key-001")
        .send({ reason: "Teh habis", itemIds: [teh.id] });

    const first = await refund();
    expect(first.status).toBe(201);
    const again = await refund();
    expect(again.status).toBe(201);
    expect(again.body).toEqual(first.body);
    expect(await prisma.cashRefund.count()).toBe(1);
  });

  it("order QR pelanggan dikirim ulang → satu order; scope per meja", async () => {
    const s = await setup();
    const send = () =>
      agent()
        .post(`${s.P}/orders`)
        .set("Idempotency-Key", "qr-key-000001")
        .send({ items: [{ productId: s.kopi.id, quantity: 1 }] });
    const first = await send();
    expect(first.status).toBe(201);
    expect((await send()).body.data.id).toBe(first.body.data.id);
    expect(await prisma.order.count()).toBe(1);

    // Key yang sama di kasir (scope lain) tidak bentrok.
    expect((await s.posOrder("qr-key-000001")).status).toBe(201);
    expect(await prisma.order.count()).toBe(2);
  });

  it("kunci lebih dari 7 hari dihapus job", async () => {
    const s = await setup();
    await s.posOrder("old-key-00001");
    await s.posOrder("new-key-00001");
    await prisma.idempotencyKey.updateMany({
      where: { key: "old-key-00001" },
      data: { createdAt: new Date(Date.now() - 8 * 86_400_000) },
    });
    expect(await purgeIdempotencyKeys()).toBe(1);
    expect((await prisma.idempotencyKey.findMany()).map((k) => k.key)).toEqual(["new-key-00001"]);
  });
});
