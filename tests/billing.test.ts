import { createHash } from "node:crypto";
import { prisma } from "../src/config/prisma";
import { createUser, resetDbWithPlans } from "./helpers/db";
import { loginAs, raw } from "./helpers/http";

// Midtrans tidak dipanggil sungguhan: fetch di-mock.
const SERVER_KEY = process.env.MIDTRANS_SERVER_KEY!;

type MidtransState = { transaction_status: string; gross_amount: string; fraud_status?: string } | null;
let midtransStatus: MidtransState = null; // jawaban Status API
let snapFails = false;
const fetchMock = jest.spyOn(global, "fetch");

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

beforeEach(async () => {
  await resetDbWithPlans();
  midtransStatus = null;
  snapFails = false;
  fetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes("/snap/v1/transactions")) {
      return snapFails
        ? json(400, { error_messages: ["bad request"] })
        : json(201, { token: "snap-token", redirect_url: "https://app.sandbox.midtrans.com/snap/v4/redirection/x" });
    }
    if (url.endsWith("/status")) {
      if (!midtransStatus) return json(404, { status_code: "404", status_message: "Transaction doesn't exist." });
      const orderId = decodeURIComponent(url.split("/v2/")[1]!.replace("/status", ""));
      return json(200, { status_code: "200", order_id: orderId, transaction_id: `trx-${orderId}`, ...midtransStatus });
    }
    throw new Error(`fetch tak terduga: ${url}`);
  });
});
afterAll(() => prisma.$disconnect());

const priceId = async (code: string, interval: "MONTHLY" | "YEARLY") =>
  (await prisma.planPrice.findFirstOrThrow({ where: { plan: { code }, interval } })).id;

const setup = async () => {
  await createUser({ email: "owner@test.com" });
  const { agent: owner } = await loginAs("owner@test.com");
  const businessId = (await owner.post("/api/v1/businesses").send({ name: "Kopi Senja" })).body.data.id as string;
  const B = `/api/v1/businesses/${businessId}`;
  const checkout = async (code = "BASIC", interval: "MONTHLY" | "YEARLY" = "MONTHLY") =>
    owner.post(`${B}/subscription/checkout`).send({ planPriceId: await priceId(code, interval) });
  const planCode = async () => (await owner.get(B)).body.data.entitlement.plan.code as string;
  return { owner, businessId, B, checkout, planCode };
};

// Notifikasi webhook dengan signature yang benar.
const notify = (orderId: string, grossAmount: string, statusCode = "200", signature?: string) =>
  raw()
    .post("/api/v1/webhooks/midtrans") // tanpa header CSRF, seperti Midtrans
    .send({
      order_id: orderId,
      status_code: statusCode,
      gross_amount: grossAmount,
      transaction_status: "settlement",
      signature_key:
        signature ??
        createHash("sha512").update(`${orderId}${statusCode}${grossAmount}${SERVER_KEY}`).digest("hex"),
    });

describe("POST /businesses/:id/subscription/checkout", () => {
  it("OWNER → snap token; subscription & payment PENDING; paket masih FREE", async () => {
    const s = await setup();
    const res = await s.checkout("BASIC", "YEARLY");
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ snapToken: "snap-token", amount: "990000", currency: "IDR" });

    // Request ke Snap: order_id berprefix, nominal setelah diskon, basic auth server key.
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("https://app.sandbox.midtrans.com/snap/v1/transactions");
    const body = JSON.parse(String(init!.body));
    expect(body.transaction_details).toEqual({ order_id: `SUB-${res.body.data.paymentId}`, gross_amount: 990000 });
    expect((init!.headers as Record<string, string>).Authorization).toBe(
      `Basic ${Buffer.from(`${SERVER_KEY}:`).toString("base64")}`,
    );

    const payment = await prisma.subscriptionPayment.findUniqueOrThrow({
      where: { id: res.body.data.paymentId },
      include: { subscription: true },
    });
    expect(payment.status).toBe("PENDING");
    expect(payment.subscription.status).toBe("PENDING");
    expect(await s.planCode()).toBe("FREE");
  });

  it("paket FREE → 400; ADMIN → 403; harga tidak ada → 404", async () => {
    const s = await setup();
    expect((await s.checkout("FREE")).status).toBe(400);
    expect((await s.owner.post(`${s.B}/subscription/checkout`).send({ planPriceId: crypto.randomUUID() })).status).toBe(
      404,
    );

    const admin = await createUser({ email: "admin@test.com" });
    await prisma.businessMember.create({ data: { businessId: s.businessId, userId: admin.id, role: "ADMIN" } });
    const { agent } = await loginAs("admin@test.com");
    const res = await agent.post(`${s.B}/subscription/checkout`).send({ planPriceId: await priceId("BASIC", "MONTHLY") });
    expect(res.status).toBe(403);
  });

  it("Midtrans menolak → 502, checkout ditutup (FAILED / CANCELLED)", async () => {
    const s = await setup();
    snapFails = true;
    const res = await s.checkout();
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe("payment_gateway_error");

    const payment = await prisma.subscriptionPayment.findFirstOrThrow({ include: { subscription: true } });
    expect(payment.status).toBe("FAILED");
    expect(payment.subscription.status).toBe("CANCELLED");
  });
});

describe("POST /webhooks/midtrans", () => {
  it("signature salah → 401, tidak ada perubahan", async () => {
    const s = await setup();
    const { paymentId } = (await s.checkout()).body.data;
    midtransStatus = { transaction_status: "settlement", gross_amount: "99000.00" };
    const res = await notify(`SUB-${paymentId}`, "99000.00", "200", "a".repeat(128));
    expect(res.status).toBe(401);
    expect(await s.planCode()).toBe("FREE");
  });

  it("settlement → paket aktif 1 bulan, FREE dibatalkan; notifikasi duplikat diabaikan", async () => {
    const s = await setup();
    const { paymentId } = (await s.checkout()).body.data;
    midtransStatus = { transaction_status: "settlement", gross_amount: "99000.00" };

    expect((await notify(`SUB-${paymentId}`, "99000.00")).status).toBe(200);
    expect((await notify(`SUB-${paymentId}`, "99000.00")).status).toBe(200);

    expect(await s.planCode()).toBe("BASIC");
    const payment = await prisma.subscriptionPayment.findUniqueOrThrow({
      where: { id: paymentId },
      include: { subscription: true },
    });
    expect(payment).toMatchObject({ status: "PAID", providerReference: `trx-SUB-${paymentId}` });
    expect(payment.subscription.status).toBe("ACTIVE");
    const days = (payment.subscription.currentPeriodEnd!.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(27);
    expect(days).toBeLessThan(32);

    const subs = await prisma.subscription.findMany({ where: { businessId: s.businessId, status: "ACTIVE" } });
    expect(subs).toHaveLength(1);
    expect(await prisma.auditLog.count({ where: { action: "subscription-payment.paid" } })).toBe(1);
  });

  it("status diambil dari API Midtrans, bukan dari body; nominal beda → tidak diaktifkan", async () => {
    const s = await setup();
    const { paymentId } = (await s.checkout()).body.data;

    // Body bilang settlement, API bilang masih pending.
    midtransStatus = { transaction_status: "pending", gross_amount: "99000.00" };
    await notify(`SUB-${paymentId}`, "99000.00");
    expect(await s.planCode()).toBe("FREE");

    midtransStatus = { transaction_status: "settlement", gross_amount: "1000.00" };
    await notify(`SUB-${paymentId}`, "1000.00");
    expect(await s.planCode()).toBe("FREE");
    expect((await prisma.subscriptionPayment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe("PENDING");
  });

  it("expire → payment EXPIRED, subscription CANCELLED", async () => {
    const s = await setup();
    const { paymentId } = (await s.checkout()).body.data;
    midtransStatus = { transaction_status: "expire", gross_amount: "99000.00" };
    await notify(`SUB-${paymentId}`, "99000.00", "407");

    const payment = await prisma.subscriptionPayment.findUniqueOrThrow({
      where: { id: paymentId },
      include: { subscription: true },
    });
    expect(payment.status).toBe("EXPIRED");
    expect(payment.subscription.status).toBe("CANCELLED");
    expect(await s.planCode()).toBe("FREE");
  });

  it("order_id tidak dikenal → 200 tanpa efek", async () => {
    const res = await notify("payment_notif_test_123", "10000.00");
    expect(res.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("GET /businesses/:id/subscription/payments/:paymentId", () => {
  it("masih PENDING → sinkron ke Midtrans (cadangan webhook)", async () => {
    const s = await setup();
    const { paymentId } = (await s.checkout()).body.data;

    let res = await s.owner.get(`${s.B}/subscription/payments/${paymentId}`);
    expect(res.body.data.status).toBe("PENDING");

    midtransStatus = { transaction_status: "settlement", gross_amount: "99000.00" };
    res = await s.owner.get(`${s.B}/subscription/payments/${paymentId}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: "PAID", subscription: { status: "ACTIVE", plan: { code: "BASIC" } } });
  });

  it("belum pernah dibuka di Snap & sudah lewat expiresAt → EXPIRED", async () => {
    const s = await setup();
    const { paymentId } = (await s.checkout()).body.data;
    await prisma.subscriptionPayment.update({
      where: { id: paymentId },
      data: { expiresAt: new Date(Date.now() - 10 * 60_000) },
    });
    const res = await s.owner.get(`${s.B}/subscription/payments/${paymentId}`);
    expect(res.body.data.status).toBe("EXPIRED");
  });

  it("pembayaran business lain → 404", async () => {
    const s = await setup();
    const { paymentId } = (await s.checkout()).body.data;
    await createUser({ email: "x@test.com" });
    const { agent } = await loginAs("x@test.com");
    const other = (await agent.post("/api/v1/businesses").send({ name: "Lain" })).body.data.id;
    expect((await agent.get(`/api/v1/businesses/${other}/subscription/payments/${paymentId}`)).status).toBe(404);
  });
});

describe("periode langganan", () => {
  it("perpanjang paket yang sama → periode disambung dari akhir periode lama", async () => {
    const s = await setup();
    midtransStatus = { transaction_status: "settlement", gross_amount: "99000.00" };
    const first = (await s.checkout()).body.data.paymentId;
    await notify(`SUB-${first}`, "99000.00");
    const firstEnd = (await prisma.subscriptionPayment.findUniqueOrThrow({
      where: { id: first },
      include: { subscription: true },
    })).subscription.currentPeriodEnd!;

    const second = (await s.checkout()).body.data.paymentId;
    await notify(`SUB-${second}`, "99000.00");
    const renewed = (await prisma.subscriptionPayment.findUniqueOrThrow({
      where: { id: second },
      include: { subscription: true },
    })).subscription;
    expect(renewed.currentPeriodStart!.getTime()).toBe(firstEnd.getTime());
    expect(renewed.currentPeriodEnd!.getTime()).toBeGreaterThan(firstEnd.getTime());
  });

  it("periode berbayar lewat → masa tenggang 3 hari (PAST_DUE), lalu entitlement FREE (EXPIRED)", async () => {
    const s = await setup();
    midtransStatus = { transaction_status: "settlement", gross_amount: "99000.00" };
    const paymentId = (await s.checkout()).body.data.paymentId;
    await notify(`SUB-${paymentId}`, "99000.00");
    expect(await s.planCode()).toBe("BASIC");

    const endAt = (msAgo: number) =>
      prisma.subscription.updateMany({
        where: { businessId: s.businessId, status: "ACTIVE" },
        data: { currentPeriodEnd: new Date(Date.now() - msAgo) },
      });

    await endAt(1000);
    let entitlement = (await s.owner.get(s.B)).body.data.entitlement;
    expect(entitlement).toMatchObject({ status: "PAST_DUE", plan: { code: "BASIC" } });

    await endAt(3 * 24 * 60 * 60 * 1000 + 1000);
    entitlement = (await s.owner.get(s.B)).body.data.entitlement;
    expect(entitlement.plan.code).toBe("FREE");
    expect(entitlement.status).toBe("EXPIRED");
  });
});
