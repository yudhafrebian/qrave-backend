import { createHash } from "node:crypto";
import { prisma } from "../src/config/prisma";
import { createUser, openShift, resetDbWithPlans, setPlan } from "./helpers/db";
import { agent, loginAs, raw } from "./helpers/http";

// Midtrans di-mock: status per order_id diatur oleh test.
const SERVER_KEY = process.env.MIDTRANS_SERVER_KEY!;
type Tx = { transaction_status: string; gross_amount: string; payment_type?: string };
const midtrans = new Map<string, Tx>();
let snapFails = false;
const cancelled: string[] = [];
const fetchMock = jest.spyOn(global, "fetch");

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

beforeEach(async () => {
  await resetDbWithPlans();
  midtrans.clear();
  cancelled.length = 0;
  snapFails = false;
  fetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes("/snap/v1/transactions")) {
      return snapFails ? json(500, {}) : json(201, { token: "snap-token", redirect_url: "https://snap/redirect" });
    }
    const [, rest] = url.split("/v2/");
    const [rawId, action] = rest!.split("/");
    const orderId = decodeURIComponent(rawId!);
    if (action === "cancel") {
      cancelled.push(orderId);
      return json(200, { status_code: "200" });
    }
    const tx = midtrans.get(orderId);
    if (!tx) return json(404, { status_code: "404" });
    return json(200, { status_code: "200", transaction_id: `trx-${orderId}`, ...tx });
  });
});
afterAll(() => prisma.$disconnect());

const setup = async (plan = "BASIC") => {
  await createUser({ email: "owner@test.com" });
  const { agent: owner } = await loginAs("owner@test.com");
  const businessId = (await owner.post("/api/v1/businesses").send({ name: "Kopi Senja" })).body.data.id as string;
  await setPlan(businessId, plan);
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
  const pay = (orderId: string) => agent().post(`${P}/orders/${orderId}/pay`);
  const status = (orderId: string) => agent().get(`${P}/orders/${orderId}/payment`);
  return { owner, businessId, O, P, qrOrder, pay, status };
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

const settle = (paymentId: string, payment_type = "qris") =>
  midtrans.set(`PAY-${paymentId}`, { transaction_status: "settlement", gross_amount: "20000.00", payment_type });

const getPayment = (id: string) => prisma.payment.findUniqueOrThrow({ where: { id }, include: { order: true } });

describe("POST /public/tables/:qrToken/orders/:orderId/pay", () => {
  it("paket FREE → 403 plan_feature_unavailable (bayar di kasir)", async () => {
    const s = await setup("FREE");
    const res = await s.pay(await s.qrOrder());
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("plan_feature_unavailable");
  });

  it("checkout baru 201; dipanggil lagi → checkout yang sama dipakai ulang (200)", async () => {
    const s = await setup();
    const orderId = await s.qrOrder();
    const first = await s.pay(orderId);
    expect(first.status).toBe(201);
    expect(first.body.data).toMatchObject({ snapToken: "snap-token", amount: "20000", reused: false });

    const body = JSON.parse(String(fetchMock.mock.calls[0]![1]!.body));
    expect(body.transaction_details).toEqual({ order_id: `PAY-${first.body.data.paymentId}`, gross_amount: 20000 });

    const second = await s.pay(orderId);
    expect(second.status).toBe(200);
    expect(second.body.data).toMatchObject({ paymentId: first.body.data.paymentId, reused: true });
    expect(fetchMock).toHaveBeenCalledTimes(1); // Snap tidak dipanggil lagi

    const p = await getPayment(first.body.data.paymentId);
    expect(p).toMatchObject({ status: "PENDING", provider: "midtrans", method: "OTHER" });
    expect(p.order.status).toBe("PENDING_PAYMENT");
  });

  it("token meja lain / order sudah dibayar → 404 / 409", async () => {
    const s = await setup();
    const orderId = await s.qrOrder();
    const other = (await s.owner.post(`${s.O}/tables`).send({ name: "Meja 2" })).body.data;
    expect((await agent().post(`/api/v1/public/tables/${other.qrToken}/orders/${orderId}/pay`)).status).toBe(404);

    await s.owner.post(`${s.O}/orders/${orderId}/payments`).send({ method: "CASH", cashReceived: 20000 });
    const res = await s.pay(orderId);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("order_not_payable");
  });

  it("Snap gagal → 502, payment FAILED; percobaan berikutnya membuat checkout baru", async () => {
    const s = await setup();
    const orderId = await s.qrOrder();
    snapFails = true;
    expect((await s.pay(orderId)).status).toBe(502);
    expect((await prisma.payment.findFirstOrThrow({ where: { orderId } })).status).toBe("FAILED");

    snapFails = false;
    expect((await s.pay(orderId)).status).toBe(201);
  });
});

describe("webhook & status pembayaran order", () => {
  it("settlement → PAID (metode QRIS), order PLACED, tiket dapur dibuat; duplikat diabaikan", async () => {
    const s = await setup();
    const orderId = await s.qrOrder();
    const { paymentId } = (await s.pay(orderId)).body.data;
    settle(paymentId);

    expect((await notify(`PAY-${paymentId}`)).status).toBe(200);
    expect((await notify(`PAY-${paymentId}`)).status).toBe(200);

    const p = await getPayment(paymentId);
    expect(p).toMatchObject({ status: "PAID", method: "QRIS", providerReference: `trx-PAY-${paymentId}` });
    expect(p.order.status).toBe("PLACED");
    expect(await prisma.kitchenTicket.count({ where: { orderId } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "payment.online-paid" } })).toBe(1);
  });

  it("GET status: masih PENDING → sinkron ke Midtrans (tanpa webhook)", async () => {
    const s = await setup();
    const orderId = await s.qrOrder();
    const { paymentId } = (await s.pay(orderId)).body.data;

    let res = await s.status(orderId);
    expect(res.body.data).toMatchObject({ order: { status: "PENDING_PAYMENT" }, payment: { status: "PENDING" } });

    settle(paymentId, "gopay");
    res = await s.status(orderId);
    expect(res.body.data).toMatchObject({
      order: { status: "PLACED" },
      payment: { id: paymentId, status: "PAID", method: "E_WALLET" },
    });
  });

  it("expire → EXPIRED, order tetap PENDING_PAYMENT; bayar lagi membuat checkout baru", async () => {
    const s = await setup();
    const orderId = await s.qrOrder();
    const { paymentId } = (await s.pay(orderId)).body.data;
    midtrans.set(`PAY-${paymentId}`, { transaction_status: "expire", gross_amount: "20000.00" });
    await notify(`PAY-${paymentId}`);

    const p = await getPayment(paymentId);
    expect(p.status).toBe("EXPIRED");
    expect(p.order.status).toBe("PENDING_PAYMENT");

    const again = await s.pay(orderId);
    expect(again.status).toBe(201);
    expect(again.body.data.paymentId).not.toBe(paymentId);
  });

  it("pelanggan akhirnya bayar di kasir → checkout online CANCELLED + dibatalkan di Midtrans; uang telat masuk → NEEDS_REFUND", async () => {
    const s = await setup();
    const orderId = await s.qrOrder();
    const { paymentId } = (await s.pay(orderId)).body.data;

    const cash = await s.owner.post(`${s.O}/orders/${orderId}/payments`).send({ method: "CASH", cashReceived: 20000 });
    expect(cash.status).toBe(201);
    expect((await getPayment(paymentId)).status).toBe("CANCELLED");
    expect(cancelled).toEqual([`PAY-${paymentId}`]);

    // Pelanggan ternyata sempat membayar juga.
    settle(paymentId);
    await notify(`PAY-${paymentId}`);
    const p = await getPayment(paymentId);
    expect(p.status).toBe("CANCELLED");
    expect(p.notes).toContain("NEEDS_REFUND");
    expect(p.refundRequiredAt).not.toBeNull();
    expect(p.refundedAt).toBeNull();
    expect(await prisma.payment.count({ where: { orderId, status: "PAID" } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "payment.needs-refund" } })).toBe(1);

    // Super admin me-refund dari dashboard Midtrans → notifikasi refund menutup antrean otomatis.
    midtrans.set(`PAY-${paymentId}`, { transaction_status: "refund", gross_amount: "20000.00" });
    await notify(`PAY-${paymentId}`);
    const resolved = await getPayment(paymentId);
    expect(resolved.status).toBe("CANCELLED");
    expect(resolved.refundedAt).not.toBeNull();
    expect(await prisma.auditLog.count({ where: { action: "payment.needs-refund-resolved" } })).toBe(1);
  });

  it("order dibatalkan staf → checkout online ditutup", async () => {
    const s = await setup();
    const orderId = await s.qrOrder();
    const { paymentId } = (await s.pay(orderId)).body.data;
    expect((await s.owner.post(`${s.O}/orders/${orderId}/cancel`).send({ reason: "Pelanggan pergi" })).status).toBe(200);
    expect((await getPayment(paymentId)).status).toBe("CANCELLED");
    expect(cancelled).toEqual([`PAY-${paymentId}`]);
  });

  it("refund dari dashboard Midtrans → REFUNDED, order CANCELLED; refund kasir ditolak", async () => {
    const s = await setup();
    const orderId = await s.qrOrder();
    const { paymentId } = (await s.pay(orderId)).body.data;
    settle(paymentId);
    await notify(`PAY-${paymentId}`);

    const manual = await s.owner.post(`${s.O}/payments/${paymentId}/refund`).send({ reason: "Coba refund" });
    expect(manual.status).toBe(409);
    expect(manual.body.error.code).toBe("payment_not_refundable");

    midtrans.set(`PAY-${paymentId}`, { transaction_status: "refund", gross_amount: "20000.00" });
    await notify(`PAY-${paymentId}`);
    const p = await getPayment(paymentId);
    expect(p.status).toBe("REFUNDED");
    expect(p.order.status).toBe("CANCELLED");
    expect((await prisma.kitchenTicket.findFirstOrThrow({ where: { orderId } })).status).toBe("CANCELLED");
  });
});
