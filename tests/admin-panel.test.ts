import { prisma } from "../src/config/prisma";
import { Role } from "../src/generated/prisma/enums";
import { businessDate } from "../src/lib/counter";
import { createUser, openShift, resetDbWithPlans, setPlan } from "./helpers/db";
import { loginAs } from "./helpers/http";

beforeEach(resetDbWithPlans);
afterAll(() => prisma.$disconnect());

const A = "/api/v1/admin";

// Dua business: Kopi Senja (BASIC, 1 outlet, 1 order tunai lunas) & Teh Pagi (FREE).
const setup = async () => {
  await createUser({ email: "sa@test.com", role: Role.SUPER_ADMIN });
  const { agent: sa } = await loginAs("sa@test.com");

  await createUser({ email: "owner@test.com", name: "Budi" });
  const { agent: owner } = await loginAs("owner@test.com");
  const businessId = (await owner.post("/api/v1/businesses").send({ name: "Kopi Senja" })).body.data.id as string;
  const basic = await setPlan(businessId, "BASIC");
  const B = `/api/v1/businesses/${businessId}`;
  const outletId = (await owner.post(`${B}/outlets`).send({ name: "Pusat", code: "PST" })).body.data.id as string;
  await openShift(outletId);
  const O = `/api/v1/outlets/${outletId}`;
  const kopi = (await owner.post(`${B}/products`).send({ name: "Kopi" })).body.data;
  await owner.put(`${O}/products/${kopi.id}/price`).send({ price: 20000 });

  const paidOrder = async () => {
    const orderId = (await owner.post(`${O}/orders`).send({ orderType: "TAKEAWAY", items: [{ productId: kopi.id, quantity: 1 }] })).body.data.id as string;
    const res = await owner.post(`${O}/orders/${orderId}/payments`).send({ method: "CASH", cashReceived: 20000 });
    return { orderId, paymentId: res.body.data.payment.id as string };
  };

  await createUser({ email: "other@test.com" });
  const { agent: other } = await loginAs("other@test.com");
  const otherId = (await other.post("/api/v1/businesses").send({ name: "Teh Pagi" })).body.data.id as string;

  return { sa, owner, businessId, otherId, outletId, basic, paidOrder };
};

// Pembayaran online yang masuk setelah order lunas di kasir (seperti alur NEEDS_REFUND).
const makeRefundCase = async (s: Awaited<ReturnType<typeof setup>>) => {
  const { paymentId } = await s.paidOrder();
  await prisma.payment.update({
    where: { id: paymentId },
    data: { status: "CANCELLED", provider: "midtrans", refundRequiredAt: new Date(), notes: "NEEDS_REFUND: tes" },
  });
  return paymentId;
};

describe("akses", () => {
  it("bukan super admin → 403 di semua endpoint panel", async () => {
    const s = await setup();
    for (const path of ["/dashboard", "/businesses", `/businesses/${s.businessId}`, "/payments/needs-refund", "/audit-logs"]) {
      expect((await s.owner.get(`${A}${path}`)).status).toBe(403);
    }
    expect((await s.owner.post(`${A}/payments/${s.businessId}/mark-refunded`).send({ reference: "x" })).status).toBe(403);
  });
});

describe("dashboard", () => {
  it("jumlah business, langganan per paket, pendapatan per bulan (WIB), pekerjaan tertunda", async () => {
    const s = await setup();
    await prisma.subscriptionPayment.create({
      data: { subscriptionId: s.basic.id, amount: 99000, status: "PAID", paidAt: new Date(), provider: "midtrans" },
    });
    const online = await s.paidOrder();
    await prisma.payment.update({ where: { id: online.paymentId }, data: { provider: "midtrans" } });
    await makeRefundCase(s);

    const res = await s.sa.get(`${A}/dashboard`);
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.businesses).toEqual({ total: 2, active: 2, newLast30Days: 2 });
    expect(d.subscriptions.byPlan).toEqual([
      { plan: "FREE", name: "Free", active: 1, pastDue: 0 },
      { plan: "BASIC", name: "Basic", active: 1, pastDue: 0 },
      { plan: "PRO", name: "Pro", active: 0, pastDue: 0 },
    ]);
    expect(d.subscriptions).toMatchObject({ pastDue: 0, expiredLast30Days: 0 });

    expect(d.months).toHaveLength(12);
    const thisMonth = businessDate("Asia/Jakarta").slice(0, 7);
    expect(d.months.at(-1)).toEqual({ month: thisMonth, subscriptionRevenue: "99000", onlineSales: "20000", onlineTransactions: 1 });
    expect(d.months[0]).toMatchObject({ subscriptionRevenue: "0", onlineSales: "0", onlineTransactions: 0 });

    expect(d.pending).toEqual({ needsRefund: 1, bankAccountsToVerify: 0, withdrawalsToProcess: 0 });
  });
});

describe("daftar & detail business", () => {
  it("cari nama / email pemilik, filter paket & status, pagination", async () => {
    const s = await setup();
    const list = async (q: string) => (await s.sa.get(`${A}/businesses${q}`)).body;

    const all = await list("?pageSize=1");
    expect(all.meta).toMatchObject({ total: 2, page: 1, pageSize: 1, totalPages: 2 });
    expect(all.data).toHaveLength(1);

    const byEmail = await list("?search=OWNER@test");
    expect(byEmail.data).toHaveLength(1);
    expect(byEmail.data[0]).toMatchObject({
      name: "Kopi Senja",
      owners: [{ name: "Budi", email: "owner@test.com" }],
      outletCount: 1,
      subscription: { status: "ACTIVE", plan: { code: "BASIC", name: "Basic" } },
    });

    expect((await list("?plan=free")).data.map((b: any) => b.name)).toEqual(["Teh Pagi"]);
    expect((await list("?subscriptionStatus=PAST_DUE")).meta.total).toBe(0);
    await prisma.business.update({ where: { id: s.otherId }, data: { active: false } });
    expect((await list("?active=false")).data.map((b: any) => b.name)).toEqual(["Teh Pagi"]);
    expect((await s.sa.get(`${A}/businesses?subscriptionStatus=NGAWUR`)).status).toBe(400);
  });

  it("detail: anggota, outlet, riwayat langganan, paket yang berlaku; 404", async () => {
    const s = await setup();
    const res = await s.sa.get(`${A}/businesses/${s.businessId}`);
    expect(res.status).toBe(200);
    const b = res.body.data;
    expect(b).toMatchObject({ name: "Kopi Senja", entitlement: { plan: { code: "BASIC" } } });
    expect(b.members).toEqual([{ role: "OWNER", user: expect.objectContaining({ email: "owner@test.com" }) }]);
    expect(b.outlets).toEqual([expect.objectContaining({ name: "Pusat", code: "PST" })]);
    expect(b.subscriptions.map((x: any) => [x.plan.code, x.status])).toEqual([
      ["BASIC", "ACTIVE"],
      ["FREE", "CANCELLED"],
    ]);

    expect((await s.sa.get(`${A}/businesses/00000000-0000-0000-0000-000000000000`)).status).toBe(404);
    expect((await s.sa.get(`${A}/businesses/bukan-uuid`)).status).toBe(404);
  });
});

describe("antrean perlu refund", () => {
  it("daftar terbuka → tandai sudah direfund → pindah ke selesai; kedua kalinya 409", async () => {
    const s = await setup();
    const paymentId = await makeRefundCase(s);

    const open = await s.sa.get(`${A}/payments/needs-refund`);
    expect(open.status).toBe(200);
    expect(open.body.meta.total).toBe(1);
    expect(open.body.data[0]).toMatchObject({
      id: paymentId,
      amount: "20000",
      provider: "midtrans",
      refundedAt: null,
      order: { orderNumber: expect.any(String) },
      outlet: { name: "Pusat", business: { name: "Kopi Senja" } },
    });

    const path = `${A}/payments/${paymentId}/mark-refunded`;
    expect((await s.sa.post(path).send({ reference: " " })).status).toBe(400);

    const done = await s.sa.post(path).send({ reference: "RFD-123" });
    expect(done.status).toBe(200);
    expect(done.body.data).toMatchObject({ refundReference: "RFD-123", refundedAt: expect.any(String) });

    const again = await s.sa.post(path).send({ reference: "RFD-123" });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("already_refunded");

    expect((await s.sa.get(`${A}/payments/needs-refund`)).body.meta.total).toBe(0);
    expect((await s.sa.get(`${A}/payments/needs-refund?status=resolved`)).body.data.map((p: any) => p.id)).toEqual([paymentId]);

    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "payment.needs-refund-resolved" } });
    expect(log).toMatchObject({ entityId: paymentId, businessId: s.businessId, outletId: s.outletId });
  });

  it("pembayaran biasa (bukan antrean refund) → 404", async () => {
    const s = await setup();
    const { paymentId } = await s.paidOrder();
    const res = await s.sa.post(`${A}/payments/${paymentId}/mark-refunded`).send({ reference: "RFD-1" });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("payment_not_found");
  });
});

describe("audit log", () => {
  it("terbaru dulu; filter awalan aksi, business, rentang waktu; data pelaku ikut", async () => {
    const s = await setup();
    await s.paidOrder();

    const res = await s.sa.get(`${A}/audit-logs?businessId=${s.businessId}&pageSize=100`);
    expect(res.status).toBe(200);
    const times = res.body.data.map((l: any) => Date.parse(l.createdAt));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(res.body.data.every((l: any) => l.businessId === s.businessId)).toBe(true);

    const pay = await s.sa.get(`${A}/audit-logs?action=payment.`);
    expect(pay.body.data.length).toBeGreaterThan(0);
    expect(pay.body.data.every((l: any) => l.action.startsWith("payment."))).toBe(true);
    expect(pay.body.data[0]).toMatchObject({
      user: { email: "owner@test.com" },
      business: { name: "Kopi Senja" },
      outlet: { name: "Pusat" },
    });

    const future = new Date(Date.now() + 60_000).toISOString();
    expect((await s.sa.get(`${A}/audit-logs?from=${future}`)).body.meta.total).toBe(0);
    expect((await s.sa.get(`${A}/audit-logs?businessId=bukan-uuid`)).status).toBe(400);
  });
});
