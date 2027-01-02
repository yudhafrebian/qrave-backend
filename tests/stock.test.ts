import { createHash } from "node:crypto";
import { prisma } from "../src/config/prisma";
import { env } from "../src/config/env";
import { cancelAbandonedOrders } from "../src/modules/order/order.service";
import * as socket from "../src/realtime/socket";
import { addOutletMember, createUser, openShift, resetDbWithPlans, setPlan } from "./helpers/db";
import { agent, loginAs, raw } from "./helpers/http";

// Midtrans di-mock: status per order_id diatur oleh test.
const midtrans = new Map<string, string>();
let gatewayDown = false;
const fetchMock = jest.spyOn(global, "fetch");
const emit = jest.spyOn(socket, "emitToCashier");
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

beforeEach(async () => {
  await resetDbWithPlans();
  midtrans.clear();
  gatewayDown = false;
  fetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (gatewayDown) return json(500, {});
    if (url.includes("/snap/v1/transactions")) return json(201, { token: "tok", redirect_url: "https://snap/redirect" });
    const id = decodeURIComponent(url.split("/v2/")[1]!.split("/")[0]!);
    const status = midtrans.get(id);
    if (!status) return json(404, { status_code: "404" });
    return json(200, { status_code: "200", transaction_id: `trx-${id}`, transaction_status: status, gross_amount: "10000.00", payment_type: "qris" });
  });
});
afterAll(() => prisma.$disconnect());

type Line = { productId: string; variantId?: string; quantity: number };

// Teh 10.000 (stok 5), Nasi 20.000 (tidak dihitung), Kue varian S/L 15.000 (S stok 3).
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

  const product = async (name: string, price: number) => {
    const p = (await owner.post(`${B}/products`).send({ name })).body.data;
    await manager.put(`${O}/products/${p.id}/price`).send({ price });
    return p.id as string;
  };
  const teh = await product("Teh", 10000);
  const nasi = await product("Nasi", 20000);
  const kue = await product("Kue", 15000);
  const variant = async (name: string) => {
    const v = (await owner.post(`${B}/products/${kue}/variants`).send({ name })).body.data;
    await manager.put(`${O}/variants/${v.id}/price`).send({ price: 15000 });
    return v.id as string;
  };
  const kueS = await variant("S");
  const kueL = await variant("L");

  const track = (body: object) => manager.put(`${O}/stock/tracking`).send(body);
  expect((await track({ productId: teh, trackStock: true, quantity: 5 })).status).toBe(200);
  expect((await track({ productId: kue, variantId: kueS, trackStock: true, quantity: 3 })).status).toBe(200);
  emit.mockClear();

  const table = (await manager.post(`${O}/tables`).send({ name: "Meja 1" })).body.data;
  const P = `/api/v1/public/tables/${table.qrToken}`;
  const pos = (...items: Line[]) => cashier.post(`${O}/orders`).send({ orderType: "TAKEAWAY", items });
  const qr = (...items: Line[]) => agent().post(`${P}/orders`).send({ items });
  const move = (body: object) => manager.post(`${O}/stock/movements`).send(body);
  const qty = async (productId: string, variantId?: string) =>
    (await manager.get(`${O}/stock`)).body.data.find(
      (r: any) => r.productId === productId && r.variantId === (variantId ?? null),
    ).stockQty;
  const menu = async (name: string, who: "public" | "pos" = "public") => {
    const data = who === "public" ? (await agent().get(P)).body.data.menu : (await cashier.get(`${O}/menu`)).body.data;
    return data.categories.flatMap((c: any) => c.products).find((p: any) => p.name === name);
  };
  const soldOutEvents = () => emit.mock.calls.filter((c) => c[1] === "menu:sold-out").map((c) => c[2]);
  return { owner, manager, cashier, kitchen, B, O, P, outletId, teh, nasi, kue, kueS, kueL, track, pos, qr, move, qty, menu, soldOutEvents };
};

const idle = (orderId: string, minutes = 31) =>
  prisma.order.update({ where: { id: orderId }, data: { updatedAt: new Date(Date.now() - minutes * 60_000) } });
const statusOf = async (id: string) => (await prisma.order.findUniqueOrThrow({ where: { id } })).status;

// Riwayat harus selalu cocok dengan sisa stok.
const expectLedgerConsistent = async (outletId: string) => {
  const sums = await prisma.stockMovement.groupBy({ by: ["productId", "variantId"], where: { outletId }, _sum: { quantity: true } });
  for (const s of sums) {
    const row = s.variantId
      ? await prisma.outletProductVariant.findFirstOrThrow({ where: { outletId, variantId: s.variantId } })
      : await prisma.outletProduct.findFirstOrThrow({ where: { outletId, productId: s.productId } });
    expect(s._sum.quantity).toBe(row.stockQty);
  }
};

describe("riwayat stok", () => {
  it("filter rentang waktu: from inklusif, to eksklusif, bisa digabung type", async () => {
    const s = await setup();
    const at = async (reason: string, createdAt: string) => {
      const res = await s.manager.post(`${s.O}/stock/movements`).send({ type: "RESTOCK", productId: s.teh, quantity: 1, reason });
      expect(res.status).toBe(201);
      await prisma.stockMovement.updateMany({ where: { outletId: s.outletId, reason }, data: { createdAt: new Date(createdAt) } });
    };
    await at("awal", "2020-01-01T00:00:00Z");
    await at("tengah", "2020-01-15T00:00:00Z");
    await at("akhir", "2020-02-01T00:00:00Z");
    const list = async (q: string) => {
      const res = await s.manager.get(`${s.O}/stock/movements?${q}`);
      expect(res.status).toBe(200);
      expect(res.body.meta.total).toBe(res.body.data.length);
      return res.body.data.map((m: any) => m.reason);
    };

    expect(await list("from=2020-01-01T00:00:00Z&to=2020-02-01T00:00:00Z")).toEqual(["tengah", "awal"]);
    expect(await list("to=2020-01-15T00:00:00Z")).toEqual(["awal"]);
    expect(await list("from=2020-02-01T00:00:00Z&to=2020-03-01T00:00:00Z&type=RESTOCK")).toEqual(["akhir"]);
    expect(await list("from=2020-01-01T00:00:00Z&to=2020-03-01T00:00:00Z&type=WASTE")).toEqual([]);
    expect((await s.manager.get(`${s.O}/stock/movements?from=kemarin`)).status).toBe(400);
  });
});

describe("order memotong stok", () => {
  it("POS & QR memotong saat dibuat; produk yang tidak dihitung tidak terpengaruh; riwayat tercatat", async () => {
    const s = await setup();
    const res = await s.pos({ productId: s.teh, quantity: 2 }, { productId: s.nasi, quantity: 50 }, { productId: s.kue, variantId: s.kueS, quantity: 1 });
    expect(res.status).toBe(201);
    expect(res.body.data.items[0]).not.toHaveProperty("stockHeld");
    expect((await s.qr({ productId: s.teh, quantity: 1 })).status).toBe(201);
    expect(await s.qty(s.teh)).toBe(2);
    expect(await s.qty(s.kue, s.kueS)).toBe(2);
    expect(await s.qty(s.nasi)).toBeNull();

    const list = await s.manager.get(`${s.O}/stock/movements?productId=${s.teh}&type=SALE`);
    expect(list.body.meta.total).toBe(2);
    expect(list.body.data.map((m: any) => [m.quantity, m.balanceAfter])).toEqual([[-1, 2], [-2, 3]]);
    expect(list.body.data[1]).toMatchObject({ order: { id: res.body.data.id }, createdBy: { name: "CASHIER" } });
    await expectLedgerConsistent(s.outletId);
  });

  it("melebihi sisa → 400 di semua baris barang itu, tidak ada yang terpotong", async () => {
    const s = await setup();
    const res = await s.pos(
      { productId: s.teh, quantity: 3 },
      { productId: s.kue, variantId: s.kueS, quantity: 4 },
      { productId: s.teh, quantity: 3 },
    );
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("invalid_order_items");
    expect(res.body.error.fields).toEqual({
      "items.0.productId": ["insufficient_stock:5"],
      "items.1.variantId": ["insufficient_stock:3"],
      "items.2.productId": ["insufficient_stock:5"],
    });
    expect(await s.qty(s.teh)).toBe(5);
    expect(await prisma.order.count()).toBe(0);
  });

  it("stok 0 → habis di menu, order ditolak, kasir diberi tahu; tidak reset besoknya; restock → tersedia", async () => {
    const s = await setup();
    expect(await s.menu("Teh")).toMatchObject({ soldOut: false });
    expect(await s.menu("Teh")).not.toHaveProperty("stock"); // menu publik tidak membuka sisa stok
    expect(await s.menu("Teh", "pos")).toMatchObject({ stock: 5 });
    expect(await s.menu("Nasi", "pos")).toMatchObject({ stock: null });

    await s.pos({ productId: s.teh, quantity: 5 });
    expect(s.soldOutEvents()).toEqual([{ productId: s.teh, variantId: null, soldOut: true, soldOutDate: null }]);
    expect(await s.menu("Teh")).toMatchObject({ soldOut: true });
    const rejected = await s.qr({ productId: s.teh, quantity: 1 });
    expect(rejected.body.error.fields).toEqual({ "items.0.productId": ["sold_out"] });
    // Tombol "tersedia lagi" tidak bisa mengakali stok 0.
    expect((await s.cashier.put(`${s.O}/products/${s.teh}/sold-out`).send({ soldOut: false })).body.data.soldOut).toBe(true);

    emit.mockClear();
    expect((await s.move({ type: "RESTOCK", productId: s.teh, quantity: 10 })).body.data).toMatchObject({ stockQty: 10, soldOut: false });
    expect(s.soldOutEvents()).toEqual([{ productId: s.teh, variantId: null, soldOut: false, soldOutDate: null }]);
    expect((await s.qr({ productId: s.teh, quantity: 1 })).status).toBe(201);
  });

  it("varian habis sendiri; semua varian habis → produk habis", async () => {
    const s = await setup();
    await s.pos({ productId: s.kue, variantId: s.kueS, quantity: 3 });
    let kue = await s.menu("Kue");
    expect(kue.soldOut).toBe(false);
    expect(kue.variants.map((v: any) => v.soldOut)).toEqual([false, true]); // urut nama: L, S
    await s.track({ productId: s.kue, variantId: s.kueL, trackStock: true, quantity: 0 });
    kue = await s.menu("Kue");
    expect(kue.soldOut).toBe(true);
  });

  it("rebutan sisa terakhir: 12 order bersamaan untuk 5 stok → tepat 5 berhasil, tanpa deadlock", async () => {
    const s = await setup();
    await s.move({ type: "CORRECTION", productId: s.kue, variantId: s.kueS, quantity: 50, reason: "Hitung ulang" });
    const teh = { productId: s.teh, quantity: 1 };
    const kue = { productId: s.kue, variantId: s.kueS, quantity: 1 };
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => (i % 2 ? s.qr(teh, kue) : s.pos(kue, teh))),
    );
    expect(results.map((r) => r.status).sort()).toEqual([...Array(5).fill(201), ...Array(7).fill(400)]);
    expect(await s.qty(s.teh)).toBe(0);
    expect(await s.qty(s.kue, s.kueS)).toBe(45);
    await expectLedgerConsistent(s.outletId);
  });

  it("request ulang dengan Idempotency-Key yang sama tidak memotong dua kali", async () => {
    const s = await setup();
    const send = () =>
      s.cashier.post(`${s.O}/orders`).set("Idempotency-Key", "order-key-0001").send({ orderType: "TAKEAWAY", items: [{ productId: s.teh, quantity: 2 }] });
    expect((await send()).body.data.id).toBe((await send()).body.data.id);
    expect(await s.qty(s.teh)).toBe(3);
  });
});

describe("stok kembali", () => {
  it("tambah item, hapus item, lalu batal: tidak pernah kembali dobel", async () => {
    const s = await setup();
    const order = (await s.pos({ productId: s.teh, quantity: 2 })).body.data;
    const added = await s.cashier.post(`${s.O}/orders/${order.id}/items`).send({ items: [{ productId: s.teh, quantity: 3 }] });
    expect(added.status).toBe(200);
    expect(await s.qty(s.teh)).toBe(0);
    expect((await s.cashier.post(`${s.O}/orders/${order.id}/items`).send({ items: [{ productId: s.teh, quantity: 1 }] })).status).toBe(400);

    const voided = await s.cashier.post(`${s.O}/orders/${order.id}/void-items`).send({ reason: "Salah input", itemIds: [order.items[0].id] });
    expect(voided.status).toBe(200);
    expect(await s.qty(s.teh)).toBe(2);
    expect((await s.cashier.post(`${s.O}/orders/${order.id}/cancel`).send({ reason: "Pelanggan pergi" })).status).toBe(200);
    expect(await s.qty(s.teh)).toBe(5);
    expect(await prisma.stockMovement.count({ where: { type: "RETURN", orderId: order.id } })).toBe(2);
    await expectLedgerConsistent(s.outletId);
  });

  it("refund penuh: returnStock true → kembali, tanpa itu → terbuang", async () => {
    const s = await setup();
    for (const [returnStock, left] of [[undefined, 4], [true, 4]] as const) {
      const order = (await s.pos({ productId: s.teh, quantity: 1 })).body.data;
      const paid = (await s.cashier.post(`${s.O}/orders/${order.id}/payments`).send({ method: "CASH", cashReceived: 10000 })).body.data.payment.id;
      const res = await s.manager.post(`${s.O}/payments/${paid}/refund`).send({ reason: "Pelanggan batal", returnStock });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ payment: { status: "REFUNDED" }, order: { id: order.id, status: "CANCELLED" } });
      expect(await s.qty(s.teh)).toBe(left);
    }
    await expectLedgerConsistent(s.outletId);
  });

  it("refund tunai sebagian: hanya item yang direfund yang kembali", async () => {
    const s = await setup();
    const order = (await s.pos({ productId: s.teh, quantity: 2 }, { productId: s.kue, variantId: s.kueS, quantity: 1 })).body.data;
    await s.cashier.post(`${s.O}/orders/${order.id}/payments`).send({ method: "CASH", cashReceived: 35000 });
    const item = order.items.find((i: any) => i.variantId);
    const refund = (body: object) => s.manager.post(`${s.O}/orders/${order.id}/cash-refunds`).send({ reason: "Tidak jadi", ...body });
    expect((await refund({ itemIds: [item.id], returnStock: true })).status).toBe(201);
    expect([await s.qty(s.teh), await s.qty(s.kue, s.kueS)]).toEqual([3, 3]);
    expect((await refund({})).status).toBe(201);
    expect(await s.qty(s.teh)).toBe(3); // terbuang
  });

  it("item yang ditandai dapur tidak tersedia tidak kembali saat dihapus", async () => {
    const s = await setup();
    const order = (await s.pos({ productId: s.teh, quantity: 1 }, { productId: s.nasi, quantity: 1 })).body.data;
    const ticket = (await s.kitchen.get(`${s.O}/kitchen/tickets`)).body.data[0];
    const item = ticket.items.find((i: any) => i.orderItem.productName === "Teh");
    expect((await s.kitchen.post(`${s.O}/kitchen/tickets/${ticket.id}/items/${item.id}/unavailable`)).status).toBe(200);
    await s.cashier.post(`${s.O}/orders/${order.id}/void-items`).send({ reason: "Tidak ada", itemIds: [item.orderItemId] });
    expect(await s.qty(s.teh)).toBe(4);
  });

  it("pelacakan dimatikan sebelum batal → stok tidak bertambah", async () => {
    const s = await setup();
    const order = (await s.pos({ productId: s.teh, quantity: 2 })).body.data;
    expect((await s.track({ productId: s.teh, trackStock: false })).body.data).toMatchObject({ trackStock: false, stockQty: null });
    await s.cashier.post(`${s.O}/orders/${order.id}/cancel`).send({ reason: "Batal saja" });
    expect(await prisma.outletProduct.findFirstOrThrow({ where: { productId: s.teh } })).toMatchObject({ stockQty: 3 });
    expect((await s.pos({ productId: s.teh, quantity: 90 })).status).toBe(201);
  });
});

describe("kelola stok", () => {
  it("restock, terbuang, koreksi; batas & validasi", async () => {
    const s = await setup();
    const t = { productId: s.teh };
    expect((await s.move({ ...t, type: "RESTOCK", quantity: 24, reason: "Kiriman supplier" })).body.data.stockQty).toBe(29);
    expect((await s.move({ ...t, type: "WASTE", quantity: 4, reason: "Botol pecah" })).body.data.stockQty).toBe(25);
    expect((await s.move({ ...t, type: "CORRECTION", quantity: 20, reason: "Stok opname" })).body.data.stockQty).toBe(20);
    const over = await s.move({ ...t, type: "WASTE", quantity: 21, reason: "Pecah semua" });
    expect(over.status).toBe(409);
    expect(over.body.error).toMatchObject({ code: "insufficient_stock", fields: { quantity: ["maximum_20"] } });
    for (const bad of [
      { ...t, type: "WASTE", quantity: 1 }, // tanpa alasan
      { ...t, type: "RESTOCK", quantity: 0 },
      { ...t, type: "RESTOCK", quantity: 1.5 },
      { ...t, type: "SALE", quantity: 1, reason: "Curang" },
    ]) {
      expect((await s.move(bad)).status).toBe(400);
    }
    expect((await s.move({ productId: s.nasi, type: "RESTOCK", quantity: 1 })).body.error.code).toBe("stock_not_tracked");
    expect(await prisma.auditLog.count({ where: { action: { in: ["stock.restock", "stock.waste", "stock.correction"] } } })).toBe(3);
    await expectLedgerConsistent(s.outletId);
  });

  it("restock dikirim ulang dengan key yang sama tidak menambah dua kali", async () => {
    const s = await setup();
    const send = () => s.manager.post(`${s.O}/stock/movements`).set("Idempotency-Key", "restock-0001").send({ type: "RESTOCK", productId: s.teh, quantity: 10 });
    await send();
    const again = await send();
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect(again.body.data.stockQty).toBe(15);
    expect(await s.qty(s.teh)).toBe(15);
  });

  it("pelacakan: aturan varian, sudah aktif, target salah", async () => {
    const s = await setup();
    expect((await s.track({ productId: s.kue, trackStock: true, quantity: 1 })).body.error.code).toBe("stock_per_variant");
    expect((await s.track({ productId: s.teh, trackStock: true, quantity: 1 })).body.error.code).toBe("stock_already_tracked");
    expect((await s.track({ productId: s.nasi, trackStock: true })).status).toBe(400);
    expect((await s.track({ productId: s.teh, variantId: s.kueS, trackStock: false })).status).toBe(404);
  });

  it("hak akses: kasir & dapur hanya melihat; outlet lain 404", async () => {
    const s = await setup();
    for (const staff of [s.cashier, s.kitchen]) {
      expect((await staff.get(`${s.O}/stock?tracked=true`)).body.data).toHaveLength(2);
      expect((await staff.post(`${s.O}/stock/movements`).send({ type: "RESTOCK", productId: s.teh, quantity: 1 })).status).toBe(403);
      expect((await staff.put(`${s.O}/stock/tracking`).send({ productId: s.teh, trackStock: false })).status).toBe(403);
      expect((await staff.get(`${s.O}/stock/movements`)).status).toBe(403);
    }
    await createUser({ email: "lain@test.com" });
    const { agent: other } = await loginAs("lain@test.com");
    expect((await other.get(`${s.O}/stock`)).status).toBe(404);
    expect((await s.owner.get(`${s.O}/stock`)).body.data).toHaveLength(4);

    // Stok terpisah per outlet: produk yang belum dijual di outlet kedua tidak bisa diisi.
    await prisma.plan.updateMany({ data: { maxOutlets: null } });
    const second = (await s.owner.post(`${s.B}/outlets`).send({ name: "Cabang", code: "CBG" })).body.data.id;
    expect((await s.owner.post(`/api/v1/outlets/${second}/stock/movements`).send({ type: "RESTOCK", productId: s.teh, quantity: 1 })).status).toBe(404);
  });
});

describe("order QR yang ditinggal", () => {
  it("lewat 30 menit → batal & stok kembali; yang baru, POS, atau tanpa stok dibiarkan", async () => {
    const s = await setup();
    const old = (await s.qr({ productId: s.teh, quantity: 5 })).body.data.id;
    const untracked = (await s.qr({ productId: s.nasi, quantity: 1 })).body.data.id;
    const fresh = (await s.qr({ productId: s.kue, variantId: s.kueS, quantity: 1 })).body.data.id;
    const pos = (await s.pos({ productId: s.kue, variantId: s.kueS, quantity: 1 })).body.data.id;
    for (const id of [old, untracked, pos]) await idle(id);
    await idle(fresh, 29);
    emit.mockClear();

    expect(await cancelAbandonedOrders()).toEqual({ cancelled: 1 });
    expect(await Promise.all([old, untracked, fresh, pos].map(statusOf))).toEqual(["CANCELLED", "PENDING_PAYMENT", "PENDING_PAYMENT", "PLACED"]);
    expect(await s.qty(s.teh)).toBe(5);
    expect(s.soldOutEvents()).toEqual([expect.objectContaining({ productId: s.teh, soldOut: false })]);
    expect(await prisma.auditLog.findFirstOrThrow({ where: { action: "order.auto-cancel" } })).toMatchObject({ entityId: old, actorType: "SYSTEM" });
    expect(await cancelAbandonedOrders()).toEqual({ cancelled: 0 });
    await expectLedgerConsistent(s.outletId);
  });

  it("checkout masih berlaku → ditunda; habis → batal; gateway mati → ditunda", async () => {
    const s = await setup();
    const id = (await s.qr({ productId: s.teh, quantity: 1 })).body.data.id;
    const paymentId = (await agent().post(`${s.P}/orders/${id}/pay`)).body.data.paymentId;
    await idle(id);
    expect(await cancelAbandonedOrders()).toEqual({ cancelled: 0 });

    await prisma.payment.update({ where: { id: paymentId }, data: { expiresAt: new Date(Date.now() - 10 * 60_000) } });
    gatewayDown = true; // status tidak pasti: bisa saja sudah dibayar
    expect(await cancelAbandonedOrders()).toEqual({ cancelled: 0 });
    gatewayDown = false;
    expect(await cancelAbandonedOrders()).toEqual({ cancelled: 1 });
    expect(await s.qty(s.teh)).toBe(5);
  });

  it("ternyata sudah dibayar tapi webhook hilang → masuk dapur, bukan batal", async () => {
    const s = await setup();
    const id = (await s.qr({ productId: s.teh, quantity: 1 })).body.data.id;
    const paymentId = (await agent().post(`${s.P}/orders/${id}/pay`)).body.data.paymentId;
    await prisma.payment.update({ where: { id: paymentId }, data: { expiresAt: new Date(Date.now() - 10 * 60_000) } });
    midtrans.set(`PAY-${paymentId}`, "settlement");
    await idle(id);
    expect(await cancelAbandonedOrders()).toEqual({ cancelled: 0 });
    expect(await statusOf(id)).toBe("PLACED");
    expect(await s.qty(s.teh)).toBe(4);
  });

  it("dibayar setelah dibatalkan otomatis → antrean refund, stok tidak terpotong lagi", async () => {
    const s = await setup();
    const id = (await s.qr({ productId: s.teh, quantity: 1 })).body.data.id;
    const paymentId = (await agent().post(`${s.P}/orders/${id}/pay`)).body.data.paymentId;
    await prisma.payment.update({ where: { id: paymentId }, data: { expiresAt: new Date(Date.now() - 10 * 60_000) } });
    await idle(id);
    expect(await cancelAbandonedOrders()).toEqual({ cancelled: 1 });

    const ref = `PAY-${paymentId}`;
    midtrans.set(ref, "settlement");
    const signature_key = createHash("sha512").update(`${ref}20010000.00${process.env.MIDTRANS_SERVER_KEY}`).digest("hex");
    const res = await raw().post("/api/v1/webhooks/midtrans").send({ order_id: ref, status_code: "200", gross_amount: "10000.00", signature_key });
    expect(res.status).toBe(200);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).refundRequiredAt).not.toBeNull();
    expect(await statusOf(id)).toBe("CANCELLED");
    expect(await s.qty(s.teh)).toBe(5);
  });

  it("UNPAID_ORDER_EXPIRY_MINUTES=0 → fitur mati", async () => {
    const s = await setup();
    const id = (await s.qr({ productId: s.teh, quantity: 1 })).body.data.id;
    await idle(id, 600);
    const original = env.UNPAID_ORDER_EXPIRY_MINUTES;
    env.UNPAID_ORDER_EXPIRY_MINUTES = 0;
    try {
      expect(await cancelAbandonedOrders()).toEqual({ cancelled: 0 });
    } finally {
      env.UNPAID_ORDER_EXPIRY_MINUTES = original;
    }
  });
});
