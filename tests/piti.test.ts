import { createHmac } from "node:crypto";
import { env } from "../src/config/env";
import { prisma } from "../src/config/prisma";
import { mapPitiStatus } from "../src/lib/payment-gateway/piti";
import { createUser, openShift, resetDbWithPlans, setPlan } from "./helpers/db";
import { agent, loginAs, raw } from "./helpers/http";

// Piti di-mock. Signature webhook dihitung ulang di sini langsung dari dokumentasi Piti
// (bukan memakai fungsi dari src), supaya kesalahan format ikut ketahuan.
const KEY = "lbp_test_qrave_unit_test";
const WEBHOOK_SECRET = "whsec_qrave_unit_test";
const WEBHOOK = "/api/v1/webhooks/piti";

type PitiPayment = {
  id: string;
  reference: string;
  amount: number;
  status: string;
  method: string;
  refunded_amount: number;
  merchant?: string; // sub-merchant pemilik; undefined = akun induk (Qrave)
};
const MERCHANT = "mch_kopi_senja";
const payments = new Map<string, PitiPayment>(); // key: id
const requests: { method: string; url: URL; headers: Record<string, string>; body: any }[] = [];
const fetchMock = jest.spyOn(global, "fetch");
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const saved = { gateway: env.PAYMENT_GATEWAY, key: env.PITI_SECRET_KEY, secret: env.PITI_WEBHOOK_SECRET };
beforeAll(() => {
  env.PAYMENT_GATEWAY = "piti";
  env.PITI_SECRET_KEY = KEY;
  env.PITI_WEBHOOK_SECRET = WEBHOOK_SECRET;
});
afterAll(async () => {
  env.PAYMENT_GATEWAY = saved.gateway;
  env.PITI_SECRET_KEY = saved.key;
  env.PITI_WEBHOOK_SECRET = saved.secret;
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDbWithPlans();
  payments.clear();
  requests.length = 0;
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ method: init?.method ?? "GET", url, headers, body });
    if (url.origin !== "https://pay.piti.id") return json(500, {});
    if (headers.Authorization !== `Bearer ${KEY}`) return json(401, { error: { code: "unauthorized" } });

    // Seperti Piti: tanpa header hanya terlihat payment akun induk, dengan header hanya milik merchant itu.
    const merchant = headers["Piti-Merchant"];
    if (url.pathname === "/v1/payments" && init?.method === "POST") {
      const id = `pay_${payments.size + 1}`;
      payments.set(id, { id, reference: body.reference, amount: body.amount, status: "pending", method: "any", refunded_amount: 0, merchant });
      return json(201, { id, object: "payment", status: "pending", checkout_url: `https://pay.piti.id/pay/${id}` });
    }
    if (url.pathname === "/v1/payments") {
      const ref = url.searchParams.get("reference");
      return json(200, { object: "list", data: [...payments.values()].filter((p) => p.reference === ref && p.merchant === merchant), has_more: false });
    }
    const id = url.pathname.split("/v1/payments/")[1]!;
    const p = payments.get(id);
    return p && p.merchant === merchant ? json(200, { object: "payment", ...p }) : json(404, { error: { code: "not_found" } });
  });
});

const priceId = async (code: string, interval: "MONTHLY" | "YEARLY") =>
  (await prisma.planPrice.findFirstOrThrow({ where: { plan: { code }, interval } })).id;

const setup = async (merchantStatus: string | null = "live") => {
  const user = await createUser({ email: "owner@test.com" });
  const { agent: owner } = await loginAs("owner@test.com");
  const businessId = (await owner.post("/api/v1/businesses").send({ name: "Kopi Senja" })).body.data.id as string;
  await setPlan(businessId, "BASIC");
  if (merchantStatus) {
    await prisma.pitiSubMerchant.create({
      data: { businessId, createdById: user.id, idempotencyKey: "k", requestHash: "h", pitiMerchantId: MERCHANT, name: "PT Kopi", displayName: "Kopi Senja", status: merchantStatus },
    });
  }
  const B = `/api/v1/businesses/${businessId}`;
  const outletId = (await owner.post(`${B}/outlets`).send({ name: "Pusat", code: "PST" })).body.data.id as string;
  await openShift(outletId);
  const O = `/api/v1/outlets/${outletId}`;
  const kopi = (await owner.post(`${B}/products`).send({ name: "Kopi" })).body.data;
  await owner.put(`${O}/products/${kopi.id}/price`).send({ price: 20000 });
  const table = (await owner.post(`${O}/tables`).send({ name: "Meja 1" })).body.data;
  const P = `/api/v1/public/tables/${table.qrToken}`;

  const payNewOrder = async () => {
    const orderId = (await agent().post(`${P}/orders`).send({ items: [{ productId: kopi.id, quantity: 1 }] })).body.data.id as string;
    const res = await agent().post(`${P}/orders/${orderId}/pay`);
    return { orderId, res, paymentId: res.body.data?.paymentId as string };
  };
  return { owner, businessId, outletId, B, O, P, payNewOrder };
};

const byReference = (reference: string) => [...payments.values()].find((p) => p.reference === reference)!;

// Event seperti dari Piti: body mentah ditandatangani apa adanya.
const sendEvent = (
  event: { type: string; business_id?: string; data: Record<string, unknown> },
  opts: { secret?: string; t?: number; tamper?: boolean; noSignature?: boolean } = {},
) => {
  const body = JSON.stringify({ id: `evt_${Date.now()}`, object: "event", mode: "test", created_at: new Date().toISOString(), ...event });
  const t = String(opts.t ?? Math.floor(Date.now() / 1000));
  const v1 = createHmac("sha256", opts.secret ?? WEBHOOK_SECRET).update(`${t}.${body}`).digest("hex");
  const req = raw().post(WEBHOOK).set("Content-Type", "application/json");
  if (!opts.noSignature) req.set("LayerbeatPay-Signature", `t=${t},v1=${v1}`);
  return req.send(opts.tamper ? body.replace("payment", "pAyment") : body);
};
const paidEvent = (p: PitiPayment) => sendEvent({ type: "payment.paid", data: { id: p.id, object: "payment", reference: p.reference, status: "paid" } });

describe("status Piti", () => {
  it("pemetaan status; refund sebagian dianggap REFUNDED", () => {
    expect(mapPitiStatus({ status: "pending" })).toBe("PENDING");
    expect(mapPitiStatus({ status: "paid", refunded_amount: 0 })).toBe("PAID");
    expect(mapPitiStatus({ status: "paid", refunded_amount: 5000 })).toBe("REFUNDED");
    expect(mapPitiStatus({ status: "refunded" })).toBe("REFUNDED");
    expect(mapPitiStatus({ status: "expired" })).toBe("EXPIRED");
    expect(mapPitiStatus({ status: "failed" })).toBe("FAILED");
  });
});

describe("checkout & webhook Piti (order QR)", () => {
  it("checkout: Bearer key, Idempotency-Key = reference, method any, 15 menit, redirect ke checkout_url", async () => {
    const s = await setup();
    const { res, paymentId } = await s.payNewOrder();
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ snapToken: null, redirectUrl: "https://pay.piti.id/pay/pay_1", reused: false });

    const create = requests.find((r) => r.method === "POST")!;
    expect(create.headers["Idempotency-Key"]).toBe(`PAY-${paymentId}`);
    expect(create.body).toMatchObject({ amount: 20000, reference: `PAY-${paymentId}`, method: "any", expires_in: 900 });
    expect(typeof create.body.description).toBe("string");

    const payment = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
    expect(payment.provider).toBe("piti");
  });

  it("payment.paid → status dicek ulang ke API → PAID (QRIS), order PLACED; duplikat aman", async () => {
    const s = await setup();
    const { orderId, paymentId } = await s.payNewOrder();
    const p = byReference(`PAY-${paymentId}`);
    Object.assign(p, { status: "paid", method: "qris" });

    expect((await paidEvent(p)).status).toBe(200);
    expect((await paidEvent(p)).status).toBe(200);

    const payment = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
    expect(payment).toMatchObject({ status: "PAID", method: "QRIS", providerReference: p.id });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("PLACED");
  });

  it("isi body webhook tidak dipercaya: status tetap dari API Piti", async () => {
    const s = await setup();
    const { paymentId } = await s.payNewOrder();
    const p = byReference(`PAY-${paymentId}`); // di Piti masih pending
    expect((await paidEvent(p)).status).toBe(200);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe("PENDING");
  });

  it("signature salah / body diubah / kedaluwarsa / tanpa header → 401", async () => {
    const s = await setup();
    const { paymentId } = await s.payNewOrder();
    const p = byReference(`PAY-${paymentId}`);
    Object.assign(p, { status: "paid", method: "qris" });
    const event = { type: "payment.paid", data: { id: p.id, reference: p.reference } };

    expect((await sendEvent(event, { secret: "whsec_lain" })).status).toBe(401);
    expect((await sendEvent(event, { tamper: true })).status).toBe(401);
    expect((await sendEvent(event, { t: Math.floor(Date.now() / 1000) - 600 })).status).toBe(401);
    expect((await sendEvent(event, { noSignature: true })).status).toBe(401);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe("PENDING");
  });

  it("event lain (webhook.test) → 200 diabaikan; tanpa PITI_WEBHOOK_SECRET → 503", async () => {
    expect((await sendEvent({ type: "webhook.test", data: {} })).status).toBe(200);
    env.PITI_WEBHOOK_SECRET = undefined;
    try {
      expect((await sendEvent({ type: "webhook.test", data: {} })).status).toBe(503);
    } finally {
      env.PITI_WEBHOOK_SECRET = WEBHOOK_SECRET;
    }
  });

  it("tanpa webhook: polling status pelanggan menyinkronkan ke Piti", async () => {
    const s = await setup();
    const { orderId, paymentId } = await s.payNewOrder();
    Object.assign(byReference(`PAY-${paymentId}`), { status: "paid", method: "va" });
    const res = await agent().get(`${s.P}/orders/${orderId}/payment`);
    expect(res.body.data.payment).toMatchObject({ status: "PAID", method: "VIRTUAL_ACCOUNT", provider: "piti" });
  });
});

describe("order atas nama sub-merchant (Piti-Merchant)", () => {
  it("checkout & cek status memakai merchant milik business; saldo outlet tidak bertambah; id merchant tidak bocor", async () => {
    const s = await setup();
    const { orderId, paymentId } = await s.payNewOrder();
    expect(requests.find((r) => r.method === "POST")!.headers["Piti-Merchant"]).toBe(MERCHANT);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).gatewayMerchantId).toBe(MERCHANT);

    const p = byReference(`PAY-${paymentId}`);
    Object.assign(p, { status: "paid", method: "qris" });
    expect((await paidEvent(p)).status).toBe(200);
    expect(requests.at(-1)!.headers["Piti-Merchant"]).toBe(MERCHANT);

    expect((await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe("PAID");
    expect(await prisma.outletBalanceTransaction.count()).toBe(0);
    const balance = (await s.owner.get(`${s.O}/balance`)).body.data;
    expect(Number(balance.pendingBalance) + Number(balance.availableBalance)).toBe(0);

    const status = await agent().get(`${s.P}/orders/${orderId}/payment`);
    expect(status.body.data.payment.status).toBe("PAID");
    expect(JSON.stringify(status.body)).not.toContain(MERCHANT);
  });

  it("refund.succeeded: payment dicari atas nama merchant (business_id) → REFUNDED, saldo tidak didebit", async () => {
    const s = await setup();
    const { orderId, paymentId } = await s.payNewOrder();
    const p = byReference(`PAY-${paymentId}`);
    Object.assign(p, { status: "paid", method: "qris" });
    await paidEvent(p);

    Object.assign(p, { status: "refunded", refunded_amount: 20000 });
    const event = { type: "refund.succeeded", business_id: MERCHANT, data: { id: "rf_1", payment_id: p.id, status: "succeeded" } };
    expect((await sendEvent(event)).status).toBe(200);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe("REFUNDED");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("CANCELLED");
    expect(await prisma.outletBalanceTransaction.count()).toBe(0);
  });

  it.each([null, "draft", "submitted", "rejected", "suspended"])(
    "mitra %s → 503 & onlinePayment false; tidak pernah jatuh ke akun Qrave",
    async (status) => {
      const s = await setup(status);
      expect((await agent().get(s.P)).body.data.onlinePayment).toBe(false);
      const { res } = await s.payNewOrder();
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe("payment_gateway_unavailable");
      expect(requests).toHaveLength(0);
      expect(await prisma.payment.count()).toBe(0);
    },
  );
});

describe("langganan via Piti", () => {
  it("checkout → payment.paid → paket aktif + invoice provider piti; refund.succeeded → REFUNDED", async () => {
    const s = await setup();
    const checkout = await s.owner
      .post(`${s.B}/subscription/checkout`)
      .send({ planPriceId: await priceId("PRO", "MONTHLY") });
    expect(checkout.status).toBe(201);
    const { paymentId } = checkout.body.data;
    const p = byReference(`SUB-${paymentId}`);
    expect(p.amount).toBe(249000);
    expect(p.merchant).toBeUndefined(); // uang langganan tetap ke akun Qrave

    Object.assign(p, { status: "paid", method: "qris" });
    expect((await paidEvent(p)).status).toBe(200);
    expect((await s.owner.get(s.B)).body.data.entitlement.plan.code).toBe("PRO");
    const invoice = await prisma.subscriptionInvoice.findUniqueOrThrow({ where: { paymentId } });
    expect(invoice).toMatchObject({ provider: "piti", paymentReference: p.id });

    // Refund dari dashboard Piti: event refund hanya membawa payment_id.
    Object.assign(p, { status: "refunded", refunded_amount: 249000 });
    const refund = await sendEvent({ type: "refund.succeeded", data: { id: "rf_1", object: "refund", payment_id: p.id, status: "succeeded" } });
    expect(refund.status).toBe(200);
    expect((await prisma.subscriptionPayment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe("REFUNDED");
  });
});

describe("gateway terpisah: langganan vs order", () => {
  afterEach(() => {
    env.PAYMENT_GATEWAY_SUBSCRIPTION = undefined;
    env.PAYMENT_GATEWAY_ORDER = undefined;
  });

  it("SUBSCRIPTION=piti, ORDER=none → langganan lewat Piti, bayar online order mati (503), QR onlinePayment false", async () => {
    env.PAYMENT_GATEWAY = "midtrans"; // nilai bawaan diabaikan karena keduanya diisi
    env.PAYMENT_GATEWAY_SUBSCRIPTION = "piti";
    env.PAYMENT_GATEWAY_ORDER = "none";
    try {
      const s = await setup();
      const checkout = await s.owner
        .post(`${s.B}/subscription/checkout`)
        .send({ planPriceId: await priceId("BASIC", "MONTHLY") });
      expect(checkout.status).toBe(201);
      expect(checkout.body.data.redirectUrl).toMatch(/^https:\/\/pay\.piti\.id\/pay\//);

      expect((await agent().get(s.P)).body.data.onlinePayment).toBe(false);
      requests.length = 0;
      const { res } = await s.payNewOrder();
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe("payment_gateway_unavailable");
      expect(requests).toHaveLength(0); // tidak ada request ke gateway mana pun
    } finally {
      env.PAYMENT_GATEWAY = "piti";
    }
  });

  it("tanpa PAYMENT_GATEWAY_ORDER → ikut PAYMENT_GATEWAY; key kosong → onlinePayment false", async () => {
    const s = await setup();
    expect((await agent().get(s.P)).body.data.onlinePayment).toBe(true);

    env.PITI_SECRET_KEY = undefined;
    try {
      expect((await agent().get(s.P)).body.data.onlinePayment).toBe(false);
    } finally {
      env.PITI_SECRET_KEY = KEY;
    }
  });

  it("paket tanpa fitur onlinePayment → onlinePayment false walau gateway aktif", async () => {
    const s = await setup();
    await setPlan(s.businessId, "FREE");
    expect((await agent().get(s.P)).body.data.onlinePayment).toBe(false);
  });
});
