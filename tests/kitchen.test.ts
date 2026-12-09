import { prisma } from "../src/config/prisma";
import { businessDate } from "../src/lib/counter";
import { deriveTicketStatus } from "../src/modules/kitchen/kitchen.service";
import { addOutletMember, createUser, resetDbWithPlans, setPlan } from "./helpers/db";
import { agent, loginAs } from "./helpers/http";

beforeEach(resetDbWithPlans);
afterAll(() => prisma.$disconnect());

// Outlet PRO: Kopi (modifier Gula) + Roti, meja, manager/kasir/dapur.
const setup = async () => {
  await createUser({ email: "owner@test.com" });
  const { agent: owner } = await loginAs("owner@test.com");
  const businessId = (await owner.post("/api/v1/businesses").send({ name: "Kopi Senja" })).body.data.id as string;
  await setPlan(businessId, "PRO");
  const B = `/api/v1/businesses/${businessId}`;
  const outletId = (await owner.post(`${B}/outlets`).send({ name: "Pusat", code: "PST" })).body.data.id as string;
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
  const gula = (await owner.post(`${B}/modifier-groups`).send({ name: "Gula", minSelection: 1 })).body.data;
  const less = (await owner.post(`${B}/modifier-groups/${gula.id}/options`).send({ name: "Less Sugar" })).body.data;
  await owner.put(`${B}/products/${kopi.id}/modifier-groups`).send({ modifierGroupIds: [gula.id] });
  const roti = (await owner.post(`${B}/products`).send({ name: "Roti" })).body.data;
  await manager.put(`${O}/products/${kopi.id}/price`).send({ price: 20000 });
  await manager.put(`${O}/products/${roti.id}/price`).send({ price: 15000 });
  const table = (await manager.post(`${O}/tables`).send({ name: "Meja 1" })).body.data;

  const items = [
    { productId: kopi.id, quantity: 2, modifierOptionIds: [less.id], notes: "Panas" },
    { productId: roti.id, quantity: 1 },
  ];
  const posOrder = async () =>
    (await cashier.post(`${O}/orders`).send({ orderType: "DINE_IN", tableId: table.id, items })).body.data;

  return { owner, manager, cashier, kitchen, businessId, outletId, O, table, items, posOrder };
};

type Setup = Awaited<ReturnType<typeof setup>>;
const tickets = (who: Setup["kitchen"], s: Setup, query = "") => who.get(`${s.O}/kitchen/tickets${query}`);
const orderStatus = async (s: Setup, orderId: string) =>
  (await s.cashier.get(`${s.O}/orders/${orderId}`)).body.data.status;

describe("deriveTicketStatus", () => {
  it("diturunkan dari status item (CANCELLED diabaikan)", () => {
    expect(deriveTicketStatus(["PENDING", "PENDING"])).toBe("PENDING");
    expect(deriveTicketStatus(["PENDING", "READY"])).toBe("IN_PROGRESS");
    expect(deriveTicketStatus(["READY", "CANCELLED"])).toBe("READY");
    expect(deriveTicketStatus(["CANCELLED"])).toBe("CANCELLED");
  });
});

describe("tiket dibuat otomatis", () => {
  it("order POS (PLACED) langsung punya tiket berisi semua item + modifier", async () => {
    const s = await setup();
    const order = await s.posOrder();

    const res = await tickets(s.kitchen, s);
    expect(res.status).toBe(200);
    expect(res.body.meta.serverTime).toBeDefined();
    expect(res.body.data).toHaveLength(1);

    const ymd = businessDate("Asia/Jakarta").replaceAll("-", "").slice(2);
    const ticket = res.body.data[0];
    expect(ticket).toMatchObject({
      ticketNumber: `KT-${ymd}-0001`,
      status: "PENDING",
      order: { id: order.id, orderNumber: order.orderNumber, table: { name: "Meja 1" } },
    });
    expect(ticket.items).toHaveLength(2);
    expect(ticket.items[0]).toMatchObject({
      quantity: 2,
      status: "PENDING",
      orderItem: { productName: "Kopi", notes: "Panas", modifiers: [{ name: "Less Sugar" }] },
    });
  });

  it("order QR baru masuk dapur setelah dibayar", async () => {
    const s = await setup();
    const order = (await agent().post(`/api/v1/public/tables/${s.table.qrToken}/orders`).send({ items: s.items })).body.data;
    expect((await tickets(s.kitchen, s)).body.data).toHaveLength(0);

    await s.cashier.post(`${s.O}/orders/${order.id}/payments`).send({ method: "QRIS" });
    const res = await tickets(s.kitchen, s);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].order.id).toBe(order.id);
  });
});

describe("alur masak", () => {
  it("per item: mulai masak → order IN_PREPARATION; semua siap → tiket & order READY", async () => {
    const s = await setup();
    const order = await s.posOrder();
    const ticket = (await tickets(s.kitchen, s)).body.data[0];
    const [kopi, roti] = ticket.items;
    const itemPath = (id: string) => `${s.O}/kitchen/tickets/${ticket.id}/items/${id}`;

    const started = await s.kitchen.patch(itemPath(kopi.id)).send({ status: "IN_PROGRESS" });
    expect(started.status).toBe(200);
    expect(started.body.data.status).toBe("IN_PROGRESS");
    expect(await orderStatus(s, order.id)).toBe("IN_PREPARATION");

    await s.kitchen.patch(itemPath(kopi.id)).send({ status: "READY" });
    expect(await orderStatus(s, order.id)).toBe("IN_PREPARATION");

    // Roti langsung READY tanpa IN_PROGRESS.
    const done = await s.kitchen.patch(itemPath(roti.id)).send({ status: "READY" });
    expect(done.body.data.status).toBe("READY");
    expect(done.body.data.completedAt).not.toBeNull();
    expect(await orderStatus(s, order.id)).toBe("READY");
  });

  it("satu tiket sekaligus: PENDING → READY membuat order READY", async () => {
    const s = await setup();
    const order = await s.posOrder();
    const ticket = (await tickets(s.kitchen, s)).body.data[0];

    const res = await s.kitchen.patch(`${s.O}/kitchen/tickets/${ticket.id}`).send({ status: "READY" });
    expect(res.body.data.items.map((i: { status: string }) => i.status)).toEqual(["READY", "READY"]);
    expect(await orderStatus(s, order.id)).toBe("READY");
  });

  it("tiket READY tetap tampil sampai order disajikan, lalu polling menerimanya", async () => {
    const s = await setup();
    const served = await s.posOrder();
    const waiting = await s.posOrder();
    for (const t of (await tickets(s.kitchen, s)).body.data) {
      await s.kitchen.patch(`${s.O}/kitchen/tickets/${t.id}`).send({ status: "READY" });
    }
    // Siap tapi belum diambil: masih tampil.
    expect((await tickets(s.kitchen, s)).body.data).toHaveLength(2);

    const since = (await tickets(s.kitchen, s)).body.meta.serverTime;
    await s.cashier.patch(`${s.O}/orders/${served.id}/status`).send({ status: "SERVED" });

    const active = (await tickets(s.kitchen, s)).body.data;
    expect(active.map((t: { order: { id: string } }) => t.order.id)).toEqual([waiting.id]);

    // Polling menerima tiket order yang disajikan (dengan order.status baru) supaya dihapus.
    const changed = (await tickets(s.kitchen, s, `?updatedSince=${encodeURIComponent(since)}`)).body.data;
    expect(changed).toHaveLength(1);
    expect(changed[0]).toMatchObject({ status: "READY", order: { id: served.id, status: "SERVED" } });

    // Daftar order tetap menampilkan jumlah item per order.
    const list = (await s.cashier.get(`${s.O}/orders`)).body.data;
    expect(list.map((o: { _count: { items: number } }) => o._count.items)).toEqual([2, 2]);
  });

  it("tidak bisa mundur (409); kasir tidak boleh mengubah (403) tapi boleh melihat", async () => {
    const s = await setup();
    await s.posOrder();
    const ticket = (await tickets(s.cashier, s)).body.data[0];
    const path = `${s.O}/kitchen/tickets/${ticket.id}`;

    expect((await s.cashier.patch(path).send({ status: "IN_PROGRESS" })).status).toBe(403);
    await s.kitchen.patch(path).send({ status: "READY" });
    const back = await s.kitchen.patch(path).send({ status: "IN_PROGRESS" });
    expect(back.status).toBe(409);
    expect(back.body.error.code).toBe("invalid_status_transition");
  });

  it("item / tiket outlet lain → 404", async () => {
    const s = await setup();
    await s.posOrder();
    const ticket = (await tickets(s.kitchen, s)).body.data[0];
    const other = await s.owner.post(`/api/v1/businesses/${s.businessId}/outlets`).send({ name: "Dua", code: "DUA" });
    const res = await s.owner.patch(`/api/v1/outlets/${other.body.data.id}/kitchen/tickets/${ticket.id}`).send({ status: "READY" });
    expect(res.status).toBe(404);
    expect(
      (await s.kitchen.patch(`${s.O}/kitchen/tickets/${ticket.id}/items/${ticket.id}`).send({ status: "READY" })).status,
    ).toBe(404);
  });
});

describe("pembatalan & polling", () => {
  it("order dibatalkan → tiket CANCELLED dan hilang dari daftar aktif", async () => {
    const s = await setup();
    const order = await s.posOrder();
    await s.cashier.post(`${s.O}/orders/${order.id}/cancel`).send({ reason: "Batal" });

    expect((await tickets(s.kitchen, s)).body.data).toHaveLength(0);
    const cancelled = await tickets(s.kitchen, s, "?status=CANCELLED");
    expect(cancelled.body.data[0].items.every((i: { status: string }) => i.status === "CANCELLED")).toBe(true);
  });

  it("updatedSince hanya mengembalikan tiket yang berubah setelah waktu tsb", async () => {
    const s = await setup();
    await s.posOrder();
    const first = await tickets(s.kitchen, s);
    const since = first.body.meta.serverTime as string;

    expect((await tickets(s.kitchen, s, `?updatedSince=${encodeURIComponent(since)}`)).body.data).toHaveLength(0);

    await s.kitchen.patch(`${s.O}/kitchen/tickets/${first.body.data[0].id}`).send({ status: "IN_PROGRESS" });
    const changed = await tickets(s.kitchen, s, `?updatedSince=${encodeURIComponent(since)}`);
    expect(changed.body.data).toHaveLength(1);
    expect(changed.body.data[0].status).toBe("IN_PROGRESS");
  });

  it("paket FREE tidak punya KDS → 403", async () => {
    const s = await setup();
    await setPlan(s.businessId, "FREE");
    const res = await tickets(s.kitchen, s);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("plan_feature_unavailable");
  });
});
