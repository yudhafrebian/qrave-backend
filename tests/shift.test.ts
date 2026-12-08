import { prisma } from "../src/config/prisma";
import { addOutletMember, createUser, resetDbWithPlans, setPlan } from "./helpers/db";
import { loginAs } from "./helpers/http";

beforeEach(resetDbWithPlans);
afterAll(() => prisma.$disconnect());

// Outlet BASIC tanpa pajak: Kopi 20.000, Teh 10.000. Belum ada shift.
const setup = async () => {
  await createUser({ email: "owner@test.com" });
  const { agent: owner } = await loginAs("owner@test.com");
  const businessId = (await owner.post("/api/v1/businesses").send({ name: "Kopi Senja" })).body.data.id as string;
  await setPlan(businessId, "BASIC");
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
  const teh = (await owner.post(`${B}/products`).send({ name: "Teh" })).body.data;
  await manager.put(`${O}/products/${kopi.id}/price`).send({ price: 20000 });
  await manager.put(`${O}/products/${teh.id}/price`).send({ price: 10000 });

  const order = async (items: { productId: string; quantity: number }[]) =>
    (await cashier.post(`${O}/orders`).send({ orderType: "TAKEAWAY", items })).body.data;
  const pay = (orderId: string, body: object) => cashier.post(`${O}/orders/${orderId}/payments`).send(body);
  const open = (who = cashier, openingCash = 100000) => who.post(`${O}/shifts`).send({ openingCash });
  const move = (type: "CASH_IN" | "CASH_OUT", amount: number, reason = "Keperluan toko") =>
    cashier.post(`${O}/shifts/current/movements`).send({ type, amount, reason });
  const close = (countedCash: number, who = cashier) =>
    who.post(`${O}/shifts/current/close`).send({ countedCash, notes: "Tutup" });

  return { owner, manager, cashier, kitchen, O, kopi, teh, order, pay, open, move, close };
};

describe("buka shift", () => {
  it("kasir membuka; hanya satu shift buka per outlet; dapur 403; kasir menghitung buta", async () => {
    const s = await setup();
    expect((await s.cashier.get(`${s.O}/shifts/current`)).body.data).toBeNull();
    expect((await s.open(s.kitchen)).status).toBe(403);

    const res = await s.open();
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ status: "OPEN", openingCash: "100000", openedBy: { name: "CASHIER" } });

    const again = await s.open(s.manager);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("shift_already_open");

    // Kasir tidak melihat angka sistem selama shift buka; manager melihat.
    expect((await s.cashier.get(`${s.O}/shifts/current`)).body.data).toMatchObject({ blind: true, cash: null, sales: null });
    expect((await s.manager.get(`${s.O}/shifts/current`)).body.data).toMatchObject({
      blind: false,
      cash: { openingCash: "100000", expectedCash: "100000" },
    });
    expect(await prisma.auditLog.count({ where: { action: "shift.open" } })).toBe(1);
  });

  it("dua kasir membuka bersamaan → hanya satu yang berhasil", async () => {
    const s = await setup();
    const results = await Promise.all([s.open(), s.open(s.manager)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await prisma.cashShift.count()).toBe(1);
  });

  it("tanpa shift: bayar tunai, refund tunai, kas keluar ditolak; non-tunai tetap bisa", async () => {
    const s = await setup();
    const a = await s.order([{ productId: s.kopi.id, quantity: 1 }]);
    const cash = await s.pay(a.id, { method: "CASH", cashReceived: 20000 });
    expect(cash.status).toBe(409);
    expect(cash.body.error.code).toBe("shift_not_open");
    expect((await s.move("CASH_OUT", 1000)).body.error.code).toBe("shift_not_open");

    const qris = await s.pay(a.id, { method: "QRIS" });
    expect(qris.status).toBe(201);
    expect((await prisma.payment.findFirstOrThrow()).shiftId).toBeNull();

    const refund = await s.manager.post(`${s.O}/orders/${a.id}/cash-refunds`).send({ reason: "Kopi habis" });
    expect(refund.status).toBe(409);
    expect(refund.body.error.code).toBe("shift_not_open");
  });
});

describe("rekap & tutup shift", () => {
  it("kas sistem = modal + tunai + kas masuk - kas keluar - refund; selisih saat tutup", async () => {
    const s = await setup();
    await s.open();

    // A: Kopi tunai 20.000
    const a = await s.order([{ productId: s.kopi.id, quantity: 1 }]);
    expect((await s.pay(a.id, { method: "CASH", cashReceived: 50000 })).status).toBe(201);
    // B: Teh QRIS 10.000 (tidak masuk laci)
    const b = await s.order([{ productId: s.teh.id, quantity: 1 }]);
    expect((await s.pay(b.id, { method: "QRIS" })).status).toBe(201);
    // C: Kopi + Teh tunai 30.000, lalu Teh direfund tunai 10.000
    const c = await s.order([{ productId: s.kopi.id, quantity: 1 }, { productId: s.teh.id, quantity: 1 }]);
    await s.pay(c.id, { method: "CASH", cashReceived: 30000 });
    const tehC = c.items.find((i: any) => i.productName === "Teh");
    expect((await s.manager.post(`${s.O}/orders/${c.id}/cash-refunds`).send({ reason: "Teh habis", itemIds: [tehC.id] })).status).toBe(201);
    // D: Teh tunai 10.000, lalu refund penuh
    const d = await s.order([{ productId: s.teh.id, quantity: 1 }]);
    const payD = (await s.pay(d.id, { method: "CASH", cashReceived: 10000 })).body.data.payment;
    expect((await s.manager.post(`${s.O}/payments/${payD.id}/refund`).send({ reason: "Salah input" })).status).toBe(200);
    // Kas masuk 50.000, kas keluar 15.000
    expect((await s.move("CASH_IN", 50000, "Tambah uang kecil")).status).toBe(201);
    expect((await s.move("CASH_OUT", 15000, "Beli es batu")).status).toBe(201);

    // 100.000 + 60.000 + 50.000 - 15.000 - 10.000 - 10.000 = 175.000
    const current = (await s.manager.get(`${s.O}/shifts/current`)).body.data;
    expect(current.cash).toEqual({
      openingCash: "100000",
      cashSales: "60000",
      cashIn: "50000",
      cashOut: "15000",
      cashPaymentRefunds: "10000",
      cashRefunds: "10000",
      expectedCash: "175000",
    });
    expect(current.sales).toEqual({
      count: 4,
      total: "70000",
      byMethod: [
        { method: "CASH", count: 3, amount: "60000" },
        { method: "QRIS", count: 1, amount: "10000" },
      ],
    });
    expect(current.movements.map((m: any) => [m.type, m.amount])).toEqual([["CASH_IN", "50000"], ["CASH_OUT", "15000"]]);

    // Kas keluar melebihi isi laci ditolak.
    const tooMuch = await s.move("CASH_OUT", 175001);
    expect(tooMuch.status).toBe(409);
    expect(tooMuch.body.error.code).toBe("insufficient_drawer_cash");

    // Tutup: uang dihitung 170.000 → kurang 5.000. Kasir melihat hasilnya setelah tutup.
    const closed = await s.close(170000);
    expect(closed.status).toBe(200);
    expect(closed.body.data).toMatchObject({
      status: "CLOSED",
      countedCash: "170000",
      difference: "-5000",
      closingNotes: "Tutup",
      blind: false,
      cash: { expectedCash: "175000" },
    });
    expect(await prisma.auditLog.count({ where: { action: "shift.close" } })).toBe(1);

    // Setelah tutup: tidak ada shift buka.
    expect((await s.cashier.get(`${s.O}/shifts/current`)).body.data).toBeNull();
    expect((await s.close(0)).body.error.code).toBe("shift_not_open");
    const e = await s.order([{ productId: s.teh.id, quantity: 1 }]);
    expect((await s.pay(e.id, { method: "CASH", cashReceived: 10000 })).body.error.code).toBe("shift_not_open");

    // Riwayat & detail: MANAGER ke atas.
    expect((await s.cashier.get(`${s.O}/shifts`)).status).toBe(403);
    const list = await s.manager.get(`${s.O}/shifts?status=CLOSED`);
    expect(list.body.data).toHaveLength(1);
    const detail = await s.manager.get(`${s.O}/shifts/${list.body.data[0].id}`);
    expect(detail.body.data).toMatchObject({ difference: "-5000", cash: { expectedCash: "175000" }, sales: { total: "70000" } });
  });

  it("refund penuh di shift berikutnya mengurangi kas shift berikutnya, bukan shift asal", async () => {
    const s = await setup();
    await s.open();
    const a = await s.order([{ productId: s.kopi.id, quantity: 1 }]);
    const payment = (await s.pay(a.id, { method: "CASH", cashReceived: 20000 })).body.data.payment;
    expect((await s.close(120000)).body.data.difference).toBe("0");

    await s.open(s.cashier, 50000);
    await s.manager.post(`${s.O}/payments/${payment.id}/refund`).send({ reason: "Komplain" });
    const current = (await s.manager.get(`${s.O}/shifts/current`)).body.data;
    expect(current.cash).toMatchObject({ cashSales: "0", cashPaymentRefunds: "20000", expectedCash: "30000" });
    expect(current.sales.count).toBe(0);
  });
});
