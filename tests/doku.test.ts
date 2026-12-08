import { createHash, createHmac, randomUUID } from "node:crypto";
import { env } from "../src/config/env";
import { prisma } from "../src/config/prisma";
import { fromInvoiceNumber, toInvoiceNumber } from "../src/lib/payment-gateway/doku";
import { createUser, openShift, resetDbWithPlans, setPlan } from "./helpers/db";
import { agent, loginAs, raw } from "./helpers/http";

// DOKU di-mock. Signature dihitung ulang di sini langsung dari spesifikasi DOKU
// (bukan memakai fungsi dari src), supaya kesalahan format ikut ketahuan.
const CLIENT_ID = process.env.DOKU_CLIENT_ID!;
const SECRET = process.env.DOKU_SECRET_KEY!;
const WEBHOOK = "/api/v1/webhooks/doku";

const sign = (c: { requestId: string; timestamp: string; target: string; body?: string }) => {
  const lines = [
    `Client-Id:${CLIENT_ID}`,
    `Request-Id:${c.requestId}`,
    `Request-Timestamp:${c.timestamp}`,
    `Request-Target:${c.target}`,
  ];
  if (c.body !== undefined) lines.push(`Digest:${createHash("sha256").update(c.body).digest("base64")}`);
  return `HMACSHA256=${createHmac("sha256", SECRET).update(lines.join("\n")).digest("base64")}`;
};

type DokuTx = { status: string; amount?: number; service?: string };
const doku = new Map<string, DokuTx>(); // key: invoice_number
const fetchMock = jest.spyOn(global, "fetch");
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

// Request ke DOKU harus bertanda tangan benar; kalau tidak, mock membalas 401.
const verifyOutgoing = (url: URL, init: RequestInit) => {
  const h = init.headers as Record<string, string>;
  const expected = sign({
    requestId: h["Request-Id"]!,
    timestamp: h["Request-Timestamp"]!,
    target: url.pathname,
    body: init.body as string | undefined,
  });
  return h["Client-Id"] === CLIENT_ID && h.Signature === expected && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(h["Request-Timestamp"]!);
};

beforeAll(() => {
  env.PAYMENT_GATEWAY = "doku";
});
afterAll(async () => {
  env.PAYMENT_GATEWAY = "midtrans";
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDbWithPlans();
  doku.clear();
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== "https://api-sandbox.doku.com") return json(500, {});
    if (!verifyOutgoing(url, init!)) return json(401, { error: "invalid signature" });

    if (url.pathname === "/checkout/v1/payment") {
      return json(200, {
        message: ["SUCCESS"],
        response: { payment: { token_id: "tok", url: "https://sandbox.doku.com/checkout-link-v2/tok" } },
      });
    }
    const invoice = url.pathname.split("/orders/v1/status/")[1]!;
    const tx = doku.get(invoice);
    if (!tx) return json(404, { error: { message: "not found" } });
    return json(200, {
      order: { invoice_number: invoice, amount: tx.amount ?? 20000 },
      transaction: { status: tx.status, date: new Date().toISOString() },
      service: { id: tx.service ?? "QRIS" },
    });
  });
});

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

  const payNewOrder = async () => {
    const orderId = (await agent().post(`${P}/orders`).send({ items: [{ productId: kopi.id, quantity: 1 }] })).body.data.id as string;
    const res = await agent().post(`${P}/orders/${orderId}/pay`);
    return { orderId, res, paymentId: res.body.data?.paymentId as string };
  };
  return { owner, O, P, payNewOrder };
};

// Notifikasi seperti dari DOKU: body mentah ditandatangani apa adanya.
const notify = (invoice: string, opts: { tamper?: boolean; clientId?: string } = {}) => {
  const body = JSON.stringify({ order: { invoice_number: invoice, amount: 20000 }, transaction: { status: "SUCCESS" } });
  const requestId = randomUUID();
  const timestamp = `${new Date().toISOString().slice(0, 19)}Z`;
  const signature = sign({ requestId, timestamp, target: WEBHOOK, body });
  return raw()
    .post(WEBHOOK)
    .set("Content-Type", "application/json")
    .set("Client-Id", opts.clientId ?? CLIENT_ID)
    .set("Request-Id", requestId)
    .set("Request-Timestamp", timestamp)
    .set("Signature", signature)
    .send(opts.tamper ? body.replace("20000", "1") : body);
};

const invoiceOf = (paymentId: string) => toInvoiceNumber(`PAY-${paymentId}`);

describe("invoice_number DOKU", () => {
  it("UUID dipadatkan: ≤ 30 karakter, huruf & angka saja, bisa dikembalikan", () => {
    for (let i = 0; i < 200; i++) {
      const ref = `PAY-${randomUUID()}`;
      const invoice = toInvoiceNumber(ref);
      expect(invoice.length).toBeLessThanOrEqual(30);
      expect(invoice).toMatch(/^[A-Z0-9]+$/);
      expect(fromInvoiceNumber(invoice)).toBe(ref);
    }
    expect(fromInvoiceNumber(toInvoiceNumber("SUB-00000000-0000-0000-0000-000000000000"))).toBe(
      "SUB-00000000-0000-0000-0000-000000000000",
    );
    expect(fromInvoiceNumber("INV-123")).toBeNull();
  });
});

describe("checkout & webhook DOKU", () => {
  it("checkout: request bertanda tangan, provider doku, snapToken null, redirectUrl dari DOKU", async () => {
    const s = await setup();
    const { res, paymentId } = await s.payNewOrder();
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      snapToken: null,
      redirectUrl: "https://sandbox.doku.com/checkout-link-v2/tok",
      reused: false,
    });

    const body = JSON.parse(String(fetchMock.mock.calls[0]![1]!.body));
    expect(body.order).toMatchObject({ invoice_number: invoiceOf(paymentId), amount: 20000 });
    expect(body.order.line_items).toEqual([{ name: expect.any(String), price: 20000, quantity: 1 }]);
    expect(body.payment).toEqual({ payment_due_date: 15 });

    const p = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
    expect(p).toMatchObject({ provider: "doku", status: "PENDING", checkoutToken: null });
  });

  it("notifikasi SUCCESS → status dicek ulang ke API → PAID (QRIS), order PLACED, saldo pending; duplikat aman", async () => {
    const s = await setup();
    const { orderId, paymentId } = await s.payNewOrder();
    doku.set(invoiceOf(paymentId), { status: "SUCCESS", service: "QRIS" });

    expect((await notify(invoiceOf(paymentId))).status).toBe(200);
    expect((await notify(invoiceOf(paymentId))).status).toBe(200);

    const p = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId }, include: { order: true } });
    expect(p).toMatchObject({ status: "PAID", method: "QRIS" });
    expect(p.order.status).toBe("PLACED");
    expect(await prisma.kitchenTicket.count({ where: { orderId } })).toBe(1);
    expect(await prisma.outletBalanceTransaction.count({ where: { paymentId } })).toBe(1);
  });

  it("body diubah / Client-Id lain / tanpa signature → 401, tidak ada perubahan", async () => {
    const s = await setup();
    const { paymentId } = await s.payNewOrder();
    doku.set(invoiceOf(paymentId), { status: "SUCCESS" });

    expect((await notify(invoiceOf(paymentId), { tamper: true })).status).toBe(401);
    expect((await notify(invoiceOf(paymentId), { clientId: "BRN-lain" })).status).toBe(401);
    const noSig = await raw().post(WEBHOOK).send({ order: { invoice_number: invoiceOf(paymentId) } });
    expect(noSig.status).toBe(401);

    expect((await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe("PENDING");
  });

  it("FAILED bukan status akhir (pelanggan bisa pilih metode lain); EXPIRED menutup checkout", async () => {
    const s = await setup();
    const { paymentId } = await s.payNewOrder();

    doku.set(invoiceOf(paymentId), { status: "FAILED" });
    await notify(invoiceOf(paymentId));
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe("PENDING");

    doku.set(invoiceOf(paymentId), { status: "EXPIRED" });
    await notify(invoiceOf(paymentId));
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe("EXPIRED");
  });

  it("invoice asing (tes dari dashboard) → 200 diabaikan", async () => {
    await setup();
    expect((await notify("INV-TEST-0001")).status).toBe(200);
  });

  it("pindah gateway: transaksi DOKU lama tetap dicek ke DOKU walau gateway aktif Midtrans", async () => {
    const s = await setup();
    const { orderId, paymentId } = await s.payNewOrder();
    doku.set(invoiceOf(paymentId), { status: "SUCCESS", service: "VIRTUAL_ACCOUNT" });

    env.PAYMENT_GATEWAY = "midtrans";
    try {
      const res = await agent().get(`${s.P}/orders/${orderId}/payment`);
      expect(res.status).toBe(200);
      expect(res.body.data.payment).toMatchObject({ status: "PAID", method: "VIRTUAL_ACCOUNT", provider: "doku" });
      const lastUrl = String(fetchMock.mock.calls.at(-1)![0]);
      expect(lastUrl).toContain("/orders/v1/status/");
    } finally {
      env.PAYMENT_GATEWAY = "doku";
    }
  });

  it("bayar di kasir: tidak ada API cancel DOKU, tidak ada request ke DOKU", async () => {
    const s = await setup();
    const { orderId } = await s.payNewOrder();
    const calls = fetchMock.mock.calls.length;
    const res = await s.owner.post(`${s.O}/orders/${orderId}/payments`).send({ method: "CASH", cashReceived: 20000 });
    expect(res.status).toBe(201);
    expect(fetchMock.mock.calls.length).toBe(calls);
  });
});
