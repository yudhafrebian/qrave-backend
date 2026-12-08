import { createHash } from "node:crypto";
import { prisma } from "../src/config/prisma";
import { Role } from "../src/generated/prisma/enums";
import { settleDueBalances } from "../src/modules/balance/balance.service";
import * as balanceRepo from "../src/modules/balance/balance.repository";
import { env } from "../src/config/env";
import { createUser, openShift, resetDbWithPlans, setPlan } from "./helpers/db";
import { agent, loginAs, raw } from "./helpers/http";

// Midtrans di-mock: status per order_id diatur oleh test.
const SERVER_KEY = process.env.MIDTRANS_SERVER_KEY!;
const DAY = 24 * 60 * 60 * 1000;
const midtrans = new Map<string, { transaction_status: string; gross_amount: string; payment_type?: string }>();
const fetchMock = jest.spyOn(global, "fetch");
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

beforeEach(async () => {
  await resetDbWithPlans();
  midtrans.clear();
  fetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes("/snap/v1/transactions")) return json(201, { token: "t", redirect_url: "https://snap/r" });
    const [rawId, action] = url.split("/v2/")[1]!.split("/");
    const orderId = decodeURIComponent(rawId!);
    if (action === "cancel") return json(200, { status_code: "200" });
    const tx = midtrans.get(orderId);
    if (!tx) return json(404, { status_code: "404" });
    return json(200, { status_code: "200", transaction_id: `trx-${orderId}`, ...tx });
  });
});
afterAll(() => prisma.$disconnect());

const setup = async () => {
  await createUser({ email: "owner@test.com" });
  const { agent: owner } = await loginAs("owner@test.com");
  const businessId = (await owner.post("/api/v1/businesses").send({ name: "Kopi Senja" })).body.data.id as string;
  await setPlan(businessId, "BASIC");
  const B = `/api/v1/businesses/${businessId}`;
  const outletId = (await owner.post(`${B}/outlets`).send({ name: "Pusat", code: "PST" })).body.data.id as string;
  await openShift(outletId);
  const O = `/api/v1/outlets/${outletId}`;
  const kopi = (await owner.post(`${B}/products`).send({ name: "Kopi" })).body.data;
  await owner.put(`${O}/products/${kopi.id}/price`).send({ price: 20000 });
  const table = (await owner.post(`${O}/tables`).send({ name: "Meja 1" })).body.data;
  const P = `/api/v1/public/tables/${table.qrToken}`;

  const qrOrder = async () =>
    (await agent().post(`${P}/orders`).send({ items: [{ productId: kopi.id, quantity: 1 }] })).body.data.id as string;

  // Order QR → bayar online → webhook settlement. Return paymentId.
  const payOnline = async () => {
    const orderId = await qrOrder();
    const paymentId = (await agent().post(`${P}/orders/${orderId}/pay`)).body.data.paymentId as string;
    midtrans.set(`PAY-${paymentId}`, { transaction_status: "settlement", gross_amount: "20000.00", payment_type: "qris" });
    expect((await notify(`PAY-${paymentId}`)).status).toBe(200);
    return { orderId, paymentId };
  };

  // Refund dari dashboard Midtrans → webhook.
  const refund = async (paymentId: string) => {
    midtrans.set(`PAY-${paymentId}`, { transaction_status: "refund", gross_amount: "20000.00" });
    expect((await notify(`PAY-${paymentId}`)).status).toBe(200);
  };

  const balance = async () => (await owner.get(`${O}/balance`)).body.data;
  return { owner, outletId, O, P, qrOrder, payOnline, refund, balance };
};

const notify = (orderId: string, grossAmount = "20000.00") =>
  raw()
    .post("/api/v1/webhooks/midtrans")
    .send({
      order_id: orderId,
      status_code: "200",
      gross_amount: grossAmount,
      signature_key: createHash("sha512").update(`${orderId}200${grossAmount}${SERVER_KEY}`).digest("hex"),
    });

const entries = (paymentId: string) =>
  prisma.outletBalanceTransaction.findMany({ where: { paymentId }, orderBy: { createdAt: "asc" } });

// Jauh melewati masa tahan saldo.
const later = () => new Date(Date.now() + 30 * DAY);

describe("kredit pembayaran online", () => {
  it("saldo awal 0 (belum ada row saldo)", async () => {
    const s = await setup();
    const b = await s.balance();
    expect(b).toMatchObject({ availableBalance: "0", pendingBalance: "0", outstandingRefund: "0", currency: "IDR", nextSettlementAt: null });
  });

  it("online PAID → pending bertambah, availableAt = +BALANCE_HOLD_DAYS hari; webhook duplikat tidak dobel", async () => {
    const s = await setup();
    const { paymentId } = await s.payOnline();
    await notify(`PAY-${paymentId}`); // duplikat

    const [credit, ...rest] = await entries(paymentId);
    expect(rest).toHaveLength(0);
    expect(credit).toMatchObject({ type: "PAYMENT_CREDIT", status: "PENDING", description: "Pembayaran online" });
    expect(credit!.amount.toString()).toBe("20000");
    expect(credit!.reference).toMatch(/.+/);
    const expected = credit!.createdAt.getTime() + env.BALANCE_HOLD_DAYS * DAY;
    expect(Math.abs(credit!.availableAt!.getTime() - expected)).toBeLessThan(60_000);

    const b = await s.balance();
    expect(b.pendingBalance).toBe("20000");
    expect(b.availableBalance).toBe("0");
    expect(new Date(b.nextSettlementAt).getTime()).toBe(credit!.availableAt!.getTime());
  });

  it("bayar tunai di kasir tidak masuk saldo", async () => {
    const s = await setup();
    const orderId = await s.qrOrder();
    const res = await s.owner.post(`${s.O}/orders/${orderId}/payments`).send({ method: "CASH", cashReceived: 20000 });
    expect(res.status).toBe(201);
    expect(await prisma.outletBalanceTransaction.count()).toBe(0);
    expect((await s.balance()).pendingBalance).toBe("0");
  });
});

describe("settlement", () => {
  it("belum jatuh tempo → tidak dipindah; setelah jatuh tempo → available; idempoten", async () => {
    const s = await setup();
    const { paymentId } = await s.payOnline();

    expect(await settleDueBalances()).toEqual({ settled: 0, debited: 0 });
    expect(await settleDueBalances(later())).toEqual({ settled: 1, debited: 0 });
    expect(await settleDueBalances(later())).toEqual({ settled: 0, debited: 0 });

    const b = await s.balance();
    expect(b).toMatchObject({ availableBalance: "20000", pendingBalance: "0", nextSettlementAt: null });
    expect((await entries(paymentId))[0]!.status).toBe("COMPLETED");
  });

  it("satu entri gagal tidak menghentikan entri lain; yang gagal cair di putaran berikutnya", async () => {
    const s = await setup();
    await s.payOnline();
    await s.payOnline();
    const spy = jest.spyOn(balanceRepo, "changeBalance").mockRejectedValueOnce(new Error("db putus"));
    try {
      expect(await settleDueBalances(later())).toEqual({ settled: 1, debited: 0 });
    } finally {
      spy.mockRestore();
    }
    expect((await s.balance()).availableBalance).toBe("20000");
    expect(await settleDueBalances(later())).toEqual({ settled: 1, debited: 0 });
    expect((await s.balance()).availableBalance).toBe("40000");
  });

  it("dua settlement paralel tidak memindah dua kali", async () => {
    const s = await setup();
    await s.payOnline();
    await s.payOnline();
    const [a, b] = await Promise.all([settleDueBalances(later()), settleDueBalances(later())]);
    expect(a.settled + b.settled).toBe(2);
    expect((await s.balance()).availableBalance).toBe("40000");
  });
});

describe("refund pembayaran online", () => {
  it("masih pending → kredit REVERSED, pending kembali 0, tidak ikut di-settle", async () => {
    const s = await setup();
    const { paymentId } = await s.payOnline();
    await s.refund(paymentId);

    const [credit, debit] = await entries(paymentId);
    expect(credit!.status).toBe("REVERSED");
    expect(debit).toMatchObject({ type: "REFUND_DEBIT", status: "COMPLETED" });
    expect(await settleDueBalances(later())).toEqual({ settled: 0, debited: 0 });
    expect(await s.balance()).toMatchObject({ availableBalance: "0", pendingBalance: "0" });

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "payment.online-refunded" } });
    expect((audit.newValues as any).balance).toBe("REVERSED_PENDING");
  });

  it("sudah cair & saldo cukup → available dipotong", async () => {
    const s = await setup();
    const { paymentId } = await s.payOnline();
    await settleDueBalances(later());
    await s.refund(paymentId);
    await notify(`PAY-${paymentId}`); // duplikat

    const [credit, debit, ...rest] = await entries(paymentId);
    expect(rest).toHaveLength(0);
    expect(credit!.status).toBe("COMPLETED");
    expect(debit).toMatchObject({ type: "REFUND_DEBIT", status: "COMPLETED" });
    expect(await s.balance()).toMatchObject({ availableBalance: "0", pendingBalance: "0" });
  });

  it("sudah cair & saldo sudah habis → utang; dilunasi dari pemasukan berikutnya", async () => {
    const s = await setup();
    const { paymentId } = await s.payOnline();
    await settleDueBalances(later());
    // Simulasi saldo sudah ditarik (P8).
    await prisma.outletBalance.update({ where: { outletId: s.outletId }, data: { availableBalance: 0 } });

    await s.refund(paymentId);
    expect((await entries(paymentId))[1]).toMatchObject({ type: "REFUND_DEBIT", status: "PENDING" });
    expect(await s.balance()).toMatchObject({ availableBalance: "0", outstandingRefund: "20000" });

    // Utang belum bisa dibayar selama saldo kosong.
    expect(await settleDueBalances(later())).toEqual({ settled: 0, debited: 0 });

    // Pemasukan baru cair → utang dipotong.
    await s.payOnline();
    expect(await settleDueBalances(later())).toEqual({ settled: 1, debited: 1 });
    expect(await s.balance()).toMatchObject({ availableBalance: "0", pendingBalance: "0", outstandingRefund: "0" });
    expect((await entries(paymentId))[1]!.status).toBe("COMPLETED");
  });
});

describe("endpoint", () => {
  it("riwayat transaksi: terbaru dulu, filter type, pagination", async () => {
    const s = await setup();
    const { paymentId } = await s.payOnline();
    await s.refund(paymentId);

    const all = await s.owner.get(`${s.O}/balance/transactions`);
    expect(all.status).toBe(200);
    expect(all.body.data.map((e: any) => e.type)).toEqual(["REFUND_DEBIT", "PAYMENT_CREDIT"]);
    expect(all.body.meta).toMatchObject({ total: 2, page: 1 });

    const credits = await s.owner.get(`${s.O}/balance/transactions?type=PAYMENT_CREDIT&pageSize=1`);
    expect(credits.body.data).toHaveLength(1);
    expect(credits.body.data[0].type).toBe("PAYMENT_CREDIT");

    expect((await s.owner.get(`${s.O}/balance/transactions?type=NGAWUR`)).status).toBe(400);
  });

  it("kasir & dapur 403; outlet lain 404", async () => {
    const s = await setup();
    for (const [email, role] of [["kasir@test.com", "CASHIER"], ["dapur@test.com", "KITCHEN_STAFF"]] as const) {
      await createUser({ email });
      expect((await s.owner.post(`${s.O}/members`).send({ email, role })).status).toBe(201);
      const { agent: staff } = await loginAs(email);
      expect((await staff.get(`${s.O}/balance`)).status).toBe(403);
      expect((await staff.get(`${s.O}/balance/transactions`)).status).toBe(403);
    }

    await createUser({ email: "lain@test.com" });
    const { agent: other } = await loginAs("lain@test.com");
    expect((await other.get(`${s.O}/balance`)).status).toBe(404);
  });

  it("POST /admin/balances/settle hanya super admin", async () => {
    const s = await setup();
    expect((await s.owner.post("/api/v1/admin/balances/settle")).status).toBe(403);

    await createUser({ email: "sa@test.com", role: Role.SUPER_ADMIN });
    const { agent: sa } = await loginAs("sa@test.com");
    const res = await sa.post("/api/v1/admin/balances/settle");
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ settled: 0, debited: 0 });
  });
});
