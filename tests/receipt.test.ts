import { prisma } from "../src/config/prisma";
import {
  formatDateTime,
  formatRupiah,
  TextBuilder,
  wrap,
} from "../src/modules/receipt/receipt.text";
import { addOutletMember, createUser, openShift, resetDbWithPlans, setPlan } from "./helpers/db";
import { agent, loginAs } from "./helpers/http";

beforeEach(resetDbWithPlans);
afterAll(() => prisma.$disconnect());

// Outlet BASIC dengan service 5% + PB1 10% (ADDED).
// Kopi 20.000 (+ Extra shot 5.000), Teh 10.000.
const setup = async () => {
  await createUser({ email: "owner@test.com" });
  const { agent: owner } = await loginAs("owner@test.com");
  const businessId = (await owner.post("/api/v1/businesses").send({ name: "Kopi Senja" })).body.data.id as string;
  await setPlan(businessId, "BASIC");
  const B = `/api/v1/businesses/${businessId}`;
  const outletId = (
    await owner.post(`${B}/outlets`).send({ name: "Pusat", code: "PST", address: "Jl. Mawar No. 1", phone: "0812345678" })
  ).body.data.id as string;
  const O = `/api/v1/outlets/${outletId}`;
  await openShift(outletId);
  for (const [email, role, name] of [
    ["manager@test.com", "MANAGER", "Mira"],
    ["cashier@test.com", "CASHIER", "Budi"],
    ["kitchen@test.com", "KITCHEN_STAFF", "Dodi"],
  ] as const) {
    const u = await createUser({ email, name });
    await addOutletMember(outletId, u.id, role);
  }
  const { agent: manager } = await loginAs("manager@test.com");
  const { agent: cashier } = await loginAs("cashier@test.com");
  const { agent: kitchen } = await loginAs("kitchen@test.com");

  await manager.put(`${O}/charge-setting`).send({
    tax: { mode: "ADDED", name: "PB1", rate: 10 },
    serviceCharge: { mode: "ADDED", name: "Service", rate: 5 },
  });
  const kopi = (await owner.post(`${B}/products`).send({ name: "Kopi" })).body.data;
  const teh = (await owner.post(`${B}/products`).send({ name: "Teh" })).body.data;
  const group = (await owner.post(`${B}/modifier-groups`).send({ name: "Tambahan", maxSelection: 1 })).body.data;
  const extra = (await owner.post(`${B}/modifier-groups/${group.id}/options`).send({ name: "Extra shot", priceAdjustment: 5000 })).body.data;
  await owner.put(`${B}/products/${kopi.id}/modifier-groups`).send({ modifierGroupIds: [group.id] });
  await manager.put(`${O}/products/${kopi.id}/price`).send({ price: 20000 });
  await manager.put(`${O}/products/${teh.id}/price`).send({ price: 10000 });
  const table = (await manager.post(`${O}/tables`).send({ name: "Meja 1" })).body.data;

  // Kopi 2 x 25.000 + Teh 10.000 = 60.000; service 3.000; PB1 6.300 → 69.300.
  const posOrder = async () => {
    const res = await cashier.post(`${O}/orders`).send({
      orderType: "DINE_IN",
      tableId: table.id,
      customerName: "Andi",
      items: [
        { productId: kopi.id, quantity: 2, modifierOptionIds: [extra.id], notes: "Es sedikit" },
        { productId: teh.id, quantity: 1 },
      ],
    });
    expect(res.status).toBe(201);
    expect(res.body.data.total).toBe("69300");
    return res.body.data;
  };
  const payCash = (orderId: string, cashReceived: number) =>
    cashier.post(`${O}/orders/${orderId}/payments`).send({ method: "CASH", cashReceived });
  const print = (orderId: string, who = cashier) => who.post(`${O}/orders/${orderId}/receipt`);

  return { owner, manager, cashier, kitchen, O, B, table, kopi, teh, posOrder, payCash, print };
};

const lineOf = (text: string, re: RegExp) => text.split("\n").find((l) => re.test(l));

describe("pengaturan struk", () => {
  it("default 58 mm; MANAGER mengubah, kasir hanya melihat; lebar selain 58/80 ditolak", async () => {
    const s = await setup();
    expect((await s.cashier.get(`${s.O}/receipt-setting`)).body.data).toEqual({
      header: null, footer: null, paperWidth: 58, taxId: null, charsPerLine: 32,
    });

    const body = { header: "Kopi enak tiap hari", footer: "Terima kasih!\nWiFi: senja123", paperWidth: 80, taxId: "01.234.567.8-901.000" };
    expect((await s.cashier.put(`${s.O}/receipt-setting`).send(body)).status).toBe(403);
    expect((await s.manager.put(`${s.O}/receipt-setting`).send({ ...body, paperWidth: 70 })).status).toBe(400);

    const res = await s.manager.put(`${s.O}/receipt-setting`).send(body);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ ...body, charsPerLine: 48 });
    expect((await s.cashier.get(`${s.O}/receipt-setting`)).body.data.paperWidth).toBe(80);

    // PUT mengganti semuanya: field yang tidak dikirim kembali ke default.
    expect((await s.manager.put(`${s.O}/receipt-setting`).send({ footer: "" })).body.data).toEqual({
      header: null, footer: null, paperWidth: 58, taxId: null, charsPerLine: 32,
    });
    expect(await prisma.auditLog.count({ where: { action: "outlet.receipt-setting" } })).toBe(2);
  });
});

describe("pratinjau pengaturan struk", () => {
  const preview = (s: Awaited<ReturnType<typeof setup>>, body: object, who = s.manager) =>
    who.post(`${s.O}/receipt-setting/preview`).send(body);
  const withoutTime = (text: string) => text.replace(/\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}/g, "<waktu>");

  it("memakai isi form yang belum disimpan + identitas & pajak outlet; tidak menyimpan apa pun", async () => {
    const s = await setup();
    await s.manager.put(`${s.O}/receipt-setting`).send({ header: "Header lama" });
    const audits = await prisma.auditLog.count();

    const res = await preview(s, { header: "Buka 08.00-22.00", footer: "Terima kasih!", paperWidth: 80, taxId: "01.234" });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ paperWidth: 80, charsPerLine: 48, text: expect.any(String) });
    const { text } = res.body.data;
    for (const part of ["Kopi Senja", "Pusat", "Jl. Mawar No. 1", "Telp 0812345678", "NPWP 01.234", "Buka 08.00-22.00", "Terima kasih!"]) {
      expect(text).toContain(part);
    }
    expect(text).not.toContain("Header lama");
    expect(text).not.toContain("SALINAN");
    // 2 x 25.000 + 10.000 = 60.000; service 3.000; PB1 6.300.
    expect(lineOf(text, /^PB1 10%/)).toMatch(/6\.300$/);
    expect(lineOf(text, /^TOTAL/)).toMatch(/69\.300$/);
    expect(lineOf(text, /^Kembali/)).toMatch(/30\.700$/);
    expect(Math.max(...text.split("\n").map((l: string) => l.length))).toBeLessThanOrEqual(48);

    expect((await s.cashier.get(`${s.O}/receipt-setting`)).body.data).toMatchObject({ header: "Header lama", paperWidth: 58 });
    expect(await prisma.auditLog.count()).toBe(audits);
    expect(await prisma.order.count()).toBe(0);
  });

  it("tata letaknya sama dengan struk sungguhan", async () => {
    const s = await setup();
    const form = { header: "Halo", footer: "Sampai jumpa", paperWidth: 58, taxId: null };
    await s.manager.put(`${s.O}/receipt-setting`).send(form);
    const order = await s.posOrder();
    await s.payCash(order.id, 100000);
    const real = withoutTime((await s.print(order.id)).body.data.text)
      .replace(order.orderNumber, "CONTOH-0001")
      .replace("Kasir: Budi", "Kasir: Kasir")
      .replace("Nama : Andi", "Nama : Pelanggan")
      .replace(/^Kopi$/m, "Kopi Susu")
      .replace(/^ *\* Es sedikit\n/m, "");
    expect(withoutTime((await preview(s, form)).body.data.text)).toBe(real);
  });

  it("tanpa pajak & form kosong → default 58 mm; validasi & hak akses sama dengan simpan", async () => {
    const s = await setup();
    await s.manager.put(`${s.O}/charge-setting`).send({ tax: { mode: "NONE" }, serviceCharge: { mode: "NONE" } });
    const { data } = (await preview(s, {})).body;
    expect(data).toMatchObject({ paperWidth: 58, charsPerLine: 32 });
    expect(lineOf(data.text, /^TOTAL/)).toMatch(/60\.000$/);
    expect(data.text).not.toContain("PB1");
    expect((await preview(s, { paperWidth: 70 })).status).toBe(400);
    expect((await preview(s, { header: "x".repeat(301) })).status).toBe(400);
    expect((await preview(s, {}, s.cashier)).status).toBe(403);
    expect((await preview(s, {}, s.owner)).status).toBe(200);
  });
});

describe("struk pelanggan", () => {
  it("belum bayar → TAGIHAN (tidak dihitung); lunas → STRUK; cetak ulang → SALINAN + audit", async () => {
    const s = await setup();
    const order = await s.posOrder();

    const bill = (await s.print(order.id)).body.data;
    expect(bill).toMatchObject({ type: "BILL", printNumber: null, isCopy: false, payment: null });
    expect(bill.text).toContain("TAGIHAN - BELUM DIBAYAR");

    expect((await s.payCash(order.id, 100000)).status).toBe(201);
    const res = await s.print(order.id);
    expect(res.status).toBe(200);
    const r = res.body.data;
    expect(r).toMatchObject({
      type: "RECEIPT",
      printNumber: 1,
      isCopy: false,
      paperWidth: 58,
      charsPerLine: 32,
      cashierName: "Budi",
      outlet: { businessName: "Kopi Senja", name: "Pusat", address: "Jl. Mawar No. 1", phone: "0812345678" },
      order: { orderType: "DINE_IN", tableName: "Meja 1", customerName: "Andi" },
      totals: {
        subtotal: "60000",
        serviceCharge: { mode: "ADDED", name: "Service", rate: "5", amount: "3000" },
        tax: { mode: "ADDED", name: "PB1", rate: "10", amount: "6300" },
        total: "69300",
        netTotal: "69300",
      },
      payment: { method: "CASH", methodLabel: "Tunai", cashReceived: "100000", changeAmount: "30700" },
    });
    expect(r.items[0]).toMatchObject({ name: "Kopi", quantity: 2, unitPrice: "25000", subtotal: "50000", modifiers: ["Extra shot"], notes: "Es sedikit" });

    const text: string = r.text;
    expect(text.split("\n").every((l) => l.length <= 32)).toBe(true);
    expect(text).not.toContain("TAGIHAN");
    expect(text).not.toContain("SALINAN");
    for (const re of [
      /^\s+Kopi Senja$/,
      /^  2 x 25\.000\s+50\.000$/,
      /^  \+ Extra shot$/,
      /^  \* Es sedikit$/,
      /^Subtotal\s+60\.000$/,
      /^Service 5%\s+3\.000$/,
      /^PB1 10%\s+6\.300$/,
      /^TOTAL\s+69\.300$/,
      /^Tunai\s+100\.000$/,
      /^Kembali\s+30\.700$/,
      /^Kasir: Budi$/,
      /^Meja : Meja 1$/,
      /^No   : ORD-\d{6}-0001$/,
    ]) {
      expect(lineOf(text, re)).toBeDefined();
    }
    // Angka rata kanan sampai karakter terakhir.
    expect(lineOf(text, /^TOTAL/)).toHaveLength(32);

    const copy = (await s.print(order.id)).body.data;
    expect(copy).toMatchObject({ printNumber: 2, isCopy: true });
    expect(copy.text).toContain("SALINAN (cetakan ke-2)");
    expect(await prisma.auditLog.count({ where: { action: "order.receipt-reprint" } })).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).receiptPrintCount).toBe(2);
  });

  it("kertas 80 mm, header/footer/NPWP; pajak termasuk harga tampil setelah total", async () => {
    const s = await setup();
    await s.manager.put(`${s.O}/receipt-setting`).send({
      header: "Buka 08.00-22.00",
      footer: "Terima kasih!",
      paperWidth: 80,
      taxId: "01.234.567.8-901.000",
    });
    await s.manager.put(`${s.O}/charge-setting`).send({
      tax: { mode: "INCLUDED", name: "PB1", rate: 10 },
      serviceCharge: { mode: "NONE" },
    });
    const order = (await s.cashier.post(`${s.O}/orders`).send({ orderType: "TAKEAWAY", items: [{ productId: s.teh.id, quantity: 2 }] })).body.data;
    await s.cashier.post(`${s.O}/orders/${order.id}/payments`).send({ method: "QRIS" });

    const r = (await s.print(order.id)).body.data;
    const lines: string[] = r.text.split("\n");
    expect(lines.every((l) => l.length <= 48)).toBe(true);
    expect(lines).toContain("-".repeat(48));
    expect(r.text).toContain("NPWP 01.234.567.8-901.000");
    expect(r.text).toContain("Buka 08.00-22.00");
    expect(r.text).toContain("Terima kasih!");
    const total = lines.findIndex((l) => /^TOTAL\s+20\.000$/.test(l));
    expect(total).toBeGreaterThan(-1);
    expect(lines[total + 1]).toMatch(/^Termasuk PB1 10%\s+1\.818$/);
    expect(lineOf(r.text, /^QRIS\s+20\.000$/)).toBeDefined();
    expect(lineOf(r.text, /^Tipe : Bawa pulang$/)).toBeDefined();
  });

  it("refund tunai tampil di struk dengan total bersih", async () => {
    const s = await setup();
    const order = await s.posOrder();
    await s.payCash(order.id, 70000);
    const teh = order.items.find((i: any) => i.productName === "Teh");
    const refund = await s.manager.post(`${s.O}/orders/${order.id}/cash-refunds`).send({ reason: "Teh habis", itemIds: [teh.id] });
    expect(refund.status).toBe(201);

    const r = (await s.print(order.id)).body.data;
    expect(r.items).toHaveLength(2);
    expect(r.refundedItems).toEqual([{ id: teh.id, name: "Teh", quantity: 1 }]);
    expect(r.totals.refundedAmount).toBe(refund.body.data.refund.amount);
    expect(r.text).toContain("REFUND TUNAI");
    expect(lineOf(r.text, /^TOTAL BERSIH\s+[\d.]+$/)).toBeDefined();
  });

  it("order batal tanpa bayar → 409; dapur 403; orang luar 404", async () => {
    const s = await setup();
    const order = await s.posOrder();
    await s.cashier.post(`${s.O}/orders/${order.id}/cancel`).send({ reason: "Batal pesan" });
    const res = await s.print(order.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("order_not_printable");

    const other = await s.posOrder();
    expect((await s.print(other.id, s.kitchen)).status).toBe(403);
    await createUser({ email: "lain@test.com" });
    const { agent: outsider } = await loginAs("lain@test.com");
    expect((await s.print(other.id, outsider)).status).toBe(404);
  });
});

describe("slip dapur", () => {
  it("tanpa harga; item yang dihapus tidak ikut; dapur boleh mengambil", async () => {
    const s = await setup();
    const order = await s.posOrder();
    const teh = order.items.find((i: any) => i.productName === "Teh");
    await s.cashier.post(`${s.O}/orders/${order.id}/void-items`).send({ reason: "Teh habis", itemIds: [teh.id] });

    const res = await s.kitchen.get(`${s.O}/orders/${order.id}/kitchen-slip`);
    expect(res.status).toBe(200);
    const slip = res.body.data;
    expect(slip.items).toEqual([
      { id: expect.any(String), name: "Kopi", quantity: 2, modifiers: ["Extra shot"], notes: "Es sedikit" },
    ]);
    expect(slip.text).toContain("SLIP DAPUR");
    expect(slip.text).toContain(order.orderNumber);
    expect(lineOf(slip.text, /^2x Kopi$/)).toBeDefined();
    expect(lineOf(slip.text, /^   \+ Extra shot$/)).toBeDefined();
    expect(slip.text).not.toMatch(/\d+\.\d{3}/); // tidak ada nominal rupiah
    expect(slip.text).not.toContain("Teh");
  });

  it("order QR belum dibayar / batal → 409", async () => {
    const s = await setup();
    const qr = await agent()
      .post(`/api/v1/public/tables/${s.table.qrToken}/orders`)
      .send({ items: [{ productId: s.teh.id, quantity: 1 }] });
    const res = await s.cashier.get(`${s.O}/orders/${qr.body.data.id}/kitchen-slip`);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: "order_not_printable", fields: { status: ["PENDING_PAYMENT"] } });
  });
});

describe("format teks", () => {
  it("rupiah, tanggal di zona outlet, pemotongan baris", () => {
    expect(formatRupiah("1234567")).toBe("1.234.567");
    expect(formatRupiah(-5000)).toBe("-5.000");
    expect(formatRupiah("1500.5")).toBe("1.500,50");
    expect(formatRupiah(0)).toBe("0");
    expect(formatDateTime(new Date("2026-12-07T17:30:00Z"), "Asia/Jakarta")).toBe("08/12/2026 00:30");
    expect(formatDateTime(new Date("2026-12-07T17:30:00Z"), "Asia/Jayapura")).toBe("08/12/2026 02:30");
    expect(wrap("Es Kopi Susu Gula Aren Spesial", 12)).toEqual(["Es Kopi Susu", "Gula Aren", "Spesial"]);
    expect(wrap("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);

    const t = new TextBuilder(20).row("Es Kopi Susu Gula Aren", "25.000").center("OK").toString();
    expect(t).toBe("Es Kopi Susu\nGula Aren     25.000\n         OK\n");
    expect(new TextBuilder(20).field("Nama", "Andi Pratama Wijaya").toString()).toBe("Nama : Andi Pratama\n       Wijaya\n");
  });
});
