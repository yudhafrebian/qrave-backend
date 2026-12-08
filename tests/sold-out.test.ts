import { prisma } from "../src/config/prisma";
import { addOutletMember, createUser, openShift, resetDbWithPlans, setPlan } from "./helpers/db";
import { agent, loginAs } from "./helpers/http";

beforeEach(resetDbWithPlans);
afterAll(() => prisma.$disconnect());

// Outlet BASIC (ada layar dapur): Kopi 20.000, Teh 10.000, meja, manager/kasir/dapur.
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

  const kopi = (await owner.post(`${B}/products`).send({ name: "Kopi" })).body.data;
  const teh = (await owner.post(`${B}/products`).send({ name: "Teh" })).body.data;
  const susu = (await owner.post(`${B}/products`).send({ name: "Susu" })).body.data; // belum dijual di outlet
  await manager.put(`${O}/products/${kopi.id}/price`).send({ price: 20000 });
  await manager.put(`${O}/products/${teh.id}/price`).send({ price: 10000 });
  const table = (await manager.post(`${O}/tables`).send({ name: "Meja 1" })).body.data;
  const P = `/api/v1/public/tables/${table.qrToken}`;

  const posOrder = (items: { productId: string; quantity: number }[]) =>
    cashier.post(`${O}/orders`).send({ orderType: "TAKEAWAY", items });
  const qrOrder = (items: { productId: string; quantity: number }[]) =>
    agent().post(`${P}/orders`).send({ items });
  const soldOut = (who: typeof owner, productId: string, value: boolean) =>
    who.put(`${O}/products/${productId}/sold-out`).send({ soldOut: value });
  const menuProduct = async (name: string) => {
    const menu = (await agent().get(P)).body.data.menu;
    return menu.categories.flatMap((c: any) => c.products).find((p: any) => p.name === name);
  };
  const payCash = async (orderId: string, cashReceived: number) => {
    const res = await cashier.post(`${O}/orders/${orderId}/payments`).send({ method: "CASH", cashReceived });
    expect(res.status).toBe(201);
    return res.body.data.payment.id as string;
  };
  const ticketItem = async (orderId: string, productName: string) => {
    const list = (await kitchen.get(`${O}/kitchen/tickets`)).body.data;
    const ticket = list.find((t: any) => t.order.id === orderId);
    const item = ticket.items.find((i: any) => i.orderItem.productName === productName);
    return { ticketId: ticket.id as string, itemId: item.id as string, orderItemId: item.orderItemId as string };
  };

  return { owner, manager, cashier, kitchen, outletId, O, P, kopi, teh, susu, posOrder, qrOrder, soldOut, menuProduct, payCash, ticketItem };
};

describe("tandai habis", () => {
  it("kasir menandai habis → tampil 'habis' di menu QR, pesanan QR & POS ditolak; dinyalakan lagi → bisa dipesan", async () => {
    const s = await setup();
    const res = await s.soldOut(s.cashier, s.kopi.id, true);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ productId: s.kopi.id, soldOut: true });

    expect(await s.menuProduct("Kopi")).toMatchObject({ soldOut: true });
    expect(await s.menuProduct("Teh")).toMatchObject({ soldOut: false });

    for (const order of [s.qrOrder, s.posOrder]) {
      const rejected = await order([{ productId: s.teh.id, quantity: 1 }, { productId: s.kopi.id, quantity: 1 }]);
      expect(rejected.status).toBe(400);
      expect(rejected.body.error.code).toBe("invalid_order_items");
      expect(rejected.body.error.fields).toEqual({ "items.1.productId": ["sold_out"] });
    }

    expect((await s.soldOut(s.manager, s.kopi.id, false)).body.data.soldOut).toBe(false);
    expect((await s.qrOrder([{ productId: s.kopi.id, quantity: 1 }])).status).toBe(201);
    expect(await prisma.auditLog.count({ where: { action: "outlet-product.sold-out" } })).toBe(1);
  });

  it("besoknya otomatis tersedia lagi", async () => {
    const s = await setup();
    await s.soldOut(s.kitchen, s.kopi.id, true);
    await prisma.outletProduct.updateMany({
      where: { productId: s.kopi.id },
      data: { soldOutDate: new Date("2020-01-01T00:00:00Z") },
    });
    expect(await s.menuProduct("Kopi")).toMatchObject({ soldOut: false });
    expect((await s.posOrder([{ productId: s.kopi.id, quantity: 1 }])).status).toBe(201);
  });

  it("produk yang belum dijual di outlet / orang luar → 404; body salah → 400", async () => {
    const s = await setup();
    expect((await s.soldOut(s.cashier, s.susu.id, true)).status).toBe(404);
    await createUser({ email: "lain@test.com" });
    const { agent: other } = await loginAs("lain@test.com");
    expect((await s.soldOut(other, s.kopi.id, true)).status).toBe(404);
    expect((await s.cashier.put(`${s.O}/products/${s.kopi.id}/sold-out`).send({ soldOut: "ya" })).status).toBe(400);
  });
});

describe("dapur: item tidak tersedia", () => {
  it("item batal di dapur, produk jadi habis, order muncul di daftar 'perlu ditindaklanjuti'", async () => {
    const s = await setup();
    const order = (await s.posOrder([{ productId: s.kopi.id, quantity: 1 }, { productId: s.teh.id, quantity: 1 }])).body.data;
    await s.payCash(order.id, 30000);

    const kopi = await s.ticketItem(order.id, "Kopi");
    const res = await s.kitchen.post(`${s.O}/kitchen/tickets/${kopi.ticketId}/items/${kopi.itemId}/unavailable`);
    expect(res.status).toBe(200);
    expect(res.body.data.items.find((i: any) => i.id === kopi.itemId)).toMatchObject({
      status: "CANCELLED",
      orderItem: { productName: "Kopi", unavailableAt: expect.any(String), voidedAt: null },
    });
    expect(await s.menuProduct("Kopi")).toMatchObject({ soldOut: true });

    const attention = (await s.cashier.get(`${s.O}/orders?needsAttention=true`)).body.data;
    expect(attention.map((o: any) => o.id)).toEqual([order.id]);
    expect((await s.cashier.get(`${s.O}/orders?needsAttention=false`)).body.data).toHaveLength(0);

    // Teh selesai → order READY (item batal diabaikan).
    const teh = await s.ticketItem(order.id, "Teh");
    await s.kitchen.patch(`${s.O}/kitchen/tickets/${teh.ticketId}/items/${teh.itemId}`).send({ status: "READY" });
    expect((await s.cashier.get(`${s.O}/orders/${order.id}`)).body.data.status).toBe("READY");

    // Item yang sudah READY / sudah batal tidak bisa ditandai lagi.
    for (const itemId of [teh.itemId, kopi.itemId]) {
      const again = await s.kitchen.post(`${s.O}/kitchen/tickets/${kopi.ticketId}/items/${itemId}/unavailable`);
      expect(again.status).toBe(409);
    }
    expect((await s.cashier.post(`${s.O}/kitchen/tickets/${kopi.ticketId}/items/${kopi.itemId}/unavailable`)).status).toBe(403);
    expect(await prisma.auditLog.count({ where: { action: "kitchen.item-unavailable" } })).toBe(1);
  });
});

describe("refund tunai di kasir", () => {
  it("sebagian lalu sisanya: nominal ikut pajak, order batal di akhir, pembayaran tetap PAID, laporan ikut", async () => {
    const s = await setup();
    await s.manager.put(`${s.O}/charge-setting`).send({
      tax: { mode: "ADDED", name: "PB1", rate: 10 },
      serviceCharge: { mode: "NONE" },
    });
    // 2 Kopi + 1 Teh = 50.000 + pajak 10% = 55.000
    const order = (await s.posOrder([{ productId: s.kopi.id, quantity: 2 }, { productId: s.teh.id, quantity: 1 }])).body.data;
    expect(order.total).toBe("55000");
    const paymentId = await s.payCash(order.id, 55000);
    const tehItem = order.items.find((i: any) => i.productName === "Teh");
    const path = `${s.O}/orders/${order.id}/cash-refunds`;

    // Teh habis: kembalikan 10.000 + pajaknya.
    const first = await s.manager.post(path).send({ reason: "Teh habis", itemIds: [tehItem.id] });
    expect(first.status).toBe(201);
    expect(first.body.data.refund).toMatchObject({ amount: "11000", reason: "Teh habis", items: [{ productName: "Teh", quantity: 1 }] });
    expect(first.body.data.order).toMatchObject({ status: "PLACED", total: "55000", refundedAmount: "11000" });
    const teh = await s.ticketItem(order.id, "Teh");
    expect((await s.kitchen.get(`${s.O}/kitchen/tickets`)).body.data[0].items.find((i: any) => i.id === teh.itemId).status).toBe("CANCELLED");

    // Pelanggan batal semua: sisa 44.000 dikembalikan, order CANCELLED.
    const rest = await s.manager.post(path).send({ reason: "Pelanggan batal" });
    expect(rest.status).toBe(201);
    expect(rest.body.data.refund.amount).toBe("44000");
    expect(rest.body.data.order).toMatchObject({ status: "CANCELLED", refundedAmount: "55000" });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe("PAID");

    const again = await s.manager.post(path).send({ reason: "Lagi" });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("order_not_refundable");

    const summary = (await s.manager.get(`${s.O}/reports/summary`)).body.data;
    expect(summary.sales).toMatchObject({ orderCount: 1, total: "55000", netTotal: "0" });
    expect(summary.cashRefunds).toEqual({ count: 2, amount: "55000" });
    expect((await s.manager.get(`${s.O}/reports/top-products`)).body.data.products).toEqual([]);
    expect(await prisma.auditLog.count({ where: { action: "order.cash-refund" } })).toBe(2);
  });

  it("hanya manager; order belum lunas, item salah/dobel/sudah batal ditolak; refund penuh setelah refund tunai ditolak", async () => {
    const s = await setup();
    const order = (await s.posOrder([{ productId: s.kopi.id, quantity: 1 }, { productId: s.teh.id, quantity: 1 }])).body.data;
    const [kopi, teh] = order.items;
    const path = `${s.O}/orders/${order.id}/cash-refunds`;

    expect((await s.manager.post(path).send({ reason: "Belum bayar" })).body.error.code).toBe("order_not_refundable");
    const paymentId = await s.payCash(order.id, 30000);

    expect((await s.cashier.post(path).send({ reason: "Teh habis" })).status).toBe(403);
    expect((await s.manager.post(path).send({ reason: "x" })).status).toBe(400);
    expect((await s.manager.post(path).send({ reason: "Dobel", itemIds: [teh.id, teh.id] })).status).toBe(400);
    const unknown = await s.manager.post(path).send({ reason: "Salah", itemIds: [s.kopi.id] });
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe("order_item_not_found");

    expect((await s.manager.post(path).send({ reason: "Teh habis", itemIds: [teh.id] })).body.data.refund.amount).toBe("10000");
    const twice = await s.manager.post(path).send({ reason: "Teh habis", itemIds: [teh.id, kopi.id] });
    expect(twice.status).toBe(409);
    expect(twice.body.error.code).toBe("item_already_voided");

    const full = await s.manager.post(`${s.O}/payments/${paymentId}/refund`).send({ reason: "Refund semua" });
    expect(full.status).toBe(409);
    expect(full.body.error.code).toBe("order_partially_refunded");
  });
});

describe("tanda habis per varian", () => {
  // Latte: varian S 18.000 & L 25.000.
  const withLatte = async () => {
    const s = await setup();
    const B = `/api/v1/businesses/${(await prisma.outlet.findUniqueOrThrow({ where: { id: s.outletId } })).businessId}`;
    const latte = (await s.owner.post(`${B}/products`).send({ name: "Latte" })).body.data;
    const small = (await s.owner.post(`${B}/products/${latte.id}/variants`).send({ name: "S" })).body.data;
    const large = (await s.owner.post(`${B}/products/${latte.id}/variants`).send({ name: "L" })).body.data;
    await s.manager.put(`${s.O}/products/${latte.id}/price`).send({ price: 0 }); // aktifkan produk di outlet
    await s.manager.put(`${s.O}/variants/${small.id}/price`).send({ price: 18000 });
    await s.manager.put(`${s.O}/variants/${large.id}/price`).send({ price: 25000 });
    const soldOutVariant = (variantId: string, value: boolean) =>
      s.cashier.put(`${s.O}/variants/${variantId}/sold-out`).send({ soldOut: value });
    const latteItem = (variantId: string) => ({ productId: latte.id, variantId, quantity: 1 });
    return { ...s, latte, small, large, soldOutVariant, latteItem };
  };

  it("hanya varian L habis: L ditolak, S tetap bisa; produk tidak tampil habis", async () => {
    const s = await withLatte();
    const res = await s.soldOutVariant(s.large.id, true);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ productId: s.latte.id, variantId: s.large.id, soldOut: true });

    const menu = await s.menuProduct("Latte");
    expect(menu.soldOut).toBe(false);
    expect(menu.variants.map((v: any) => [v.name, v.soldOut])).toEqual([["L", true], ["S", false]]);

    const rejected = await s.posOrder([s.latteItem(s.large.id)] as any);
    expect(rejected.status).toBe(400);
    expect(rejected.body.error.fields).toEqual({ "items.0.variantId": ["sold_out"] });
    expect((await s.posOrder([s.latteItem(s.small.id)] as any)).status).toBe(201);

    // Semua varian habis → produk tampil habis.
    await s.soldOutVariant(s.small.id, true);
    expect((await s.menuProduct("Latte")).soldOut).toBe(true);
    expect(await prisma.auditLog.count({ where: { action: "outlet-variant.sold-out" } })).toBe(2);
  });

  it("produk ditandai habis → semua varian ikut habis", async () => {
    const s = await withLatte();
    await s.soldOut(s.cashier, s.latte.id, true);
    const menu = await s.menuProduct("Latte");
    expect(menu.soldOut).toBe(true);
    expect(menu.variants.every((v: any) => v.soldOut)).toBe(true);
    expect((await s.posOrder([s.latteItem(s.small.id)] as any)).body.error.fields).toEqual({ "items.0.productId": ["sold_out"] });
  });

  it("dapur menandai Latte L tidak tersedia → hanya varian L yang habis", async () => {
    const s = await withLatte();
    const order = (await s.posOrder([s.latteItem(s.large.id)] as any)).body.data;
    const item = await s.ticketItem(order.id, "Latte");
    expect((await s.kitchen.post(`${s.O}/kitchen/tickets/${item.ticketId}/items/${item.itemId}/unavailable`)).status).toBe(200);

    const menu = await s.menuProduct("Latte");
    expect(menu.soldOut).toBe(false);
    expect(menu.variants.map((v: any) => [v.name, v.soldOut])).toEqual([["L", true], ["S", false]]);
  });

  it("varian yang belum diberi harga di outlet → 404", async () => {
    const s = await withLatte();
    const B = `/api/v1/businesses/${(await prisma.outlet.findUniqueOrThrow({ where: { id: s.outletId } })).businessId}`;
    const xl = (await s.owner.post(`${B}/products/${s.latte.id}/variants`).send({ name: "XL" })).body.data;
    expect((await s.soldOutVariant(xl.id, true)).status).toBe(404);
  });
});

describe("hapus item dari order yang belum dibayar", () => {
  it("dapur menandai tidak tersedia → bayar ditolak → kasir hapus item → total dihitung ulang → bayar", async () => {
    const s = await setup();
    await s.manager.put(`${s.O}/charge-setting`).send({
      tax: { mode: "ADDED", name: "PB1", rate: 10 },
      serviceCharge: { mode: "NONE" },
    });
    // Kopi 20.000 + Teh 10.000 + pajak 10% = 33.000, belum dibayar.
    const order = (await s.posOrder([{ productId: s.kopi.id, quantity: 1 }, { productId: s.teh.id, quantity: 1 }])).body.data;
    expect(order.total).toBe("33000");
    const kopiItem = order.items.find((i: any) => i.productName === "Kopi");
    const kopi = await s.ticketItem(order.id, "Kopi");
    await s.kitchen.post(`${s.O}/kitchen/tickets/${kopi.ticketId}/items/${kopi.itemId}/unavailable`);

    const blocked = await s.cashier.post(`${s.O}/orders/${order.id}/payments`).send({ method: "CASH", cashReceived: 33000 });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe("order_needs_attention");

    const res = await s.cashier.post(`${s.O}/orders/${order.id}/void-items`).send({ reason: "Kopi habis", itemIds: [kopiItem.id] });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ subtotal: "10000", taxAmount: "1000", total: "11000", refundedAmount: "0" });
    expect(res.body.data.items.find((i: any) => i.id === kopiItem.id).voidedAt).not.toBeNull();
    expect((await s.cashier.get(`${s.O}/orders?needsAttention=true`)).body.data).toHaveLength(0);
    expect(await prisma.cashRefund.count()).toBe(0);

    expect((await s.payCash(order.id, 11000))).toBeTruthy();
    expect(await prisma.auditLog.count({ where: { action: "order.void-items" } })).toBe(1);
  });

  it("tidak boleh mengosongkan order, order lunas, item salah/sudah dihapus; dapur 403", async () => {
    const s = await setup();
    const order = (await s.posOrder([{ productId: s.kopi.id, quantity: 1 }, { productId: s.teh.id, quantity: 1 }])).body.data;
    const [kopi, teh] = order.items;
    const path = `${s.O}/orders/${order.id}/void-items`;

    const empty = await s.cashier.post(path).send({ reason: "Habis semua", itemIds: [kopi.id, teh.id] });
    expect(empty.status).toBe(409);
    expect(empty.body.error.code).toBe("order_would_be_empty");
    expect((await s.kitchen.post(path).send({ reason: "Habis", itemIds: [teh.id] })).status).toBe(403);
    expect((await s.cashier.post(path).send({ reason: "Salah", itemIds: [s.kopi.id] })).body.error.code).toBe("order_item_not_found");

    expect((await s.cashier.post(path).send({ reason: "Teh habis", itemIds: [teh.id] })).status).toBe(200);
    expect((await s.cashier.post(path).send({ reason: "Teh habis", itemIds: [teh.id] })).body.error.code).toBe("item_already_voided");

    await s.payCash(order.id, 20000);
    const paid = await s.cashier.post(path).send({ reason: "Kopi habis", itemIds: [kopi.id] });
    expect(paid.status).toBe(409);
    expect(paid.body.error.code).toBe("order_already_paid");
  });

  it("order yang dibatalkan tidak lagi muncul di daftar perlu ditindaklanjuti", async () => {
    const s = await setup();
    const order = (await s.posOrder([{ productId: s.kopi.id, quantity: 1 }])).body.data;
    const kopi = await s.ticketItem(order.id, "Kopi");
    await s.kitchen.post(`${s.O}/kitchen/tickets/${kopi.ticketId}/items/${kopi.itemId}/unavailable`);
    expect((await s.cashier.get(`${s.O}/orders?needsAttention=true`)).body.data).toHaveLength(1);

    expect((await s.cashier.post(`${s.O}/orders/${order.id}/cancel`).send({ reason: "Kopi habis" })).status).toBe(200);
    expect((await s.cashier.get(`${s.O}/orders?needsAttention=true`)).body.data).toHaveLength(0);
  });
});
