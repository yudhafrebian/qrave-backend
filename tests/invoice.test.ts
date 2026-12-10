import { createHash } from "node:crypto";
import { Role } from "../src/generated/prisma/enums";
import { env } from "../src/config/env";
import { prisma } from "../src/config/prisma";
import { trySendMail } from "../src/lib/mailer";
import { addOutletMember, createOutlet, createUser, resetDbWithPlans } from "./helpers/db";
import { loginAs, raw } from "./helpers/http";

// Midtrans tidak dipanggil sungguhan: fetch di-mock.
const SERVER_KEY = process.env.MIDTRANS_SERVER_KEY!;
const fetchMock = jest.spyOn(global, "fetch");
const mail = jest.mocked(trySendMail);
// Jawaban Status API per order_id (webhook diverifikasi ulang ke Status API).
const statuses = new Map<string, { transaction_status: string; gross_amount: string }>();

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

beforeEach(async () => {
  await resetDbWithPlans();
  mail.mockClear();
  statuses.clear();
  fetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes("/snap/v1/transactions")) {
      return json(201, { token: "snap-token", redirect_url: "https://app.sandbox.midtrans.com/snap/v4/redirection/x" });
    }
    if (url.endsWith("/status")) {
      const orderId = decodeURIComponent(url.split("/v2/")[1]!.replace("/status", ""));
      const st = statuses.get(orderId);
      if (!st) return json(404, { status_code: "404", status_message: "Transaction doesn't exist." });
      return json(200, { status_code: "200", order_id: orderId, transaction_id: `trx-${orderId}`, ...st });
    }
    throw new Error(`fetch tak terduga: ${url}`);
  });
});
afterAll(() => prisma.$disconnect());

const priceId = async (code: string, interval: "MONTHLY" | "YEARLY") =>
  (await prisma.planPrice.findFirstOrThrow({ where: { plan: { code }, interval } })).id;

const notify = (orderId: string, grossAmount: string, transactionStatus = "settlement") => {
  statuses.set(orderId, { transaction_status: transactionStatus, gross_amount: grossAmount });
  return raw()
    .post("/api/v1/webhooks/midtrans")
    .send({
      order_id: orderId,
      status_code: "200",
      gross_amount: grossAmount,
      transaction_status: transactionStatus,
      transaction_id: `trx-${orderId}`,
      signature_key: createHash("sha512").update(`${orderId}200${grossAmount}${SERVER_KEY}`).digest("hex"),
    });
};

const setup = async (email = "owner@test.com", name = "Kopi Senja") => {
  await createUser({ email });
  const { agent: owner } = await loginAs(email);
  const businessId = (await owner.post("/api/v1/businesses").send({ name })).body.data.id as string;
  const B = `/api/v1/businesses/${businessId}`;
  // Checkout + webhook settlement → lunas.
  const pay = async (code = "BASIC", interval: "MONTHLY" | "YEARLY" = "MONTHLY") => {
    const res = await owner
      .post(`${B}/subscription/checkout`)
      .send({ planPriceId: await priceId(code, interval) });
    const { paymentId, amount } = res.body.data;
    expect((await notify(`SUB-${paymentId}`, `${amount}.00`)).status).toBe(200);
    return paymentId as string;
  };
  return { owner, businessId, B, pay };
};

const superAdmin = async () => {
  await createUser({ email: "sa@test.com", role: Role.SUPER_ADMIN });
  return (await loginAs("sa@test.com")).agent;
};

const thisMonth = () => {
  const d = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit" }).format(
    new Date(),
  );
  return d.replace("-", "/"); // "2026/12"
};

const subjects = () => mail.mock.calls.map(([m]) => m.subject);

describe("Email sambutan", () => {
  it("business baru (paket Free) → email sambutan, tanpa invoice", async () => {
    const s = await setup();
    expect(subjects()).toEqual([`Selamat datang di ${env.APP_NAME} - ${env.APP_NAME}`]);
    expect(mail.mock.calls[0]![0].to).toBe("owner@test.com");
    expect(await prisma.subscriptionInvoice.count({ where: { businessId: s.businessId } })).toBe(0);
  });
});

describe("Invoice dari pembayaran gateway", () => {
  it("lunas → invoice bernomor, email ke OWNER, terlihat di status pembayaran", async () => {
    const s = await setup();
    mail.mockClear();
    const paymentId = await s.pay("BASIC", "YEARLY");

    const invoice = await prisma.subscriptionInvoice.findUniqueOrThrow({ where: { paymentId } });
    expect(invoice.number).toBe(`INV/${thisMonth()}/00001`);
    expect(invoice).toMatchObject({
      businessId: s.businessId,
      billedName: "Kopi Senja",
      billedEmail: "owner@test.com",
      planCode: "BASIC",
      interval: "YEARLY",
      provider: "midtrans",
      paymentReference: `trx-SUB-${paymentId}`,
    });
    expect(invoice.subtotal.toString()).toBe("1188000");
    expect(invoice.discountAmount.toString()).toBe("198000");
    expect(invoice.taxAmount.toString()).toBe("0");
    expect(invoice.total.toString()).toBe("990000");

    const sub = await prisma.subscription.findFirstOrThrow({ where: { businessId: s.businessId, status: "ACTIVE" } });
    expect(invoice.periodStart).toEqual(sub.currentPeriodStart);
    expect(invoice.periodEnd).toEqual(sub.currentPeriodEnd);

    expect(subjects()).toEqual([`Pembayaran berhasil - ${env.APP_NAME}`]);
    const text = mail.mock.calls[0]![0].text as string;
    expect(text).toContain(invoice.number);
    expect(text).toContain("Rp990.000");

    const detail = await s.owner.get(`${s.B}/subscription/payments/${paymentId}`);
    expect(detail.body.data.invoice).toEqual({ id: invoice.id, number: invoice.number });
  });

  it("notifikasi duplikat tidak membuat invoice / email kedua", async () => {
    const s = await setup();
    const paymentId = await s.pay();
    mail.mockClear();
    expect((await notify(`SUB-${paymentId}`, "99000.00")).status).toBe(200);
    expect(await prisma.subscriptionInvoice.count()).toBe(1);
    expect(mail).not.toHaveBeenCalled();
  });

  it("checkout kedaluwarsa tidak memakai nomor; perpanjangan dapat invoice sendiri dengan periode sambung", async () => {
    const s = await setup();
    const expired = await s.owner
      .post(`${s.B}/subscription/checkout`)
      .send({ planPriceId: await priceId("BASIC", "MONTHLY") });
    await notify(`SUB-${expired.body.data.paymentId}`, "99000.00", "expire");
    expect(await prisma.subscriptionInvoice.count()).toBe(0);

    const first = await s.pay();
    const second = await s.pay(); // perpanjangan
    const [a, b] = await Promise.all(
      [first, second].map((paymentId) => prisma.subscriptionInvoice.findUniqueOrThrow({ where: { paymentId } })),
    );
    expect(a!.number).toBe(`INV/${thisMonth()}/00001`);
    expect(b!.number).toBe(`INV/${thisMonth()}/00002`);
    expect(b!.periodStart).toEqual(a!.periodEnd);
  });

  it("nomor urut global lintas business", async () => {
    const s1 = await setup();
    const s2 = await setup("owner2@test.com", "Bakso Mantap");
    await s1.pay();
    await s2.pay();
    const numbers = (await prisma.subscriptionInvoice.findMany({ orderBy: { number: "asc" } })).map((i) => i.number);
    expect(numbers).toEqual([`INV/${thisMonth()}/00001`, `INV/${thisMonth()}/00002`]);
  });

  it("data penerbit dari env disalin ke invoice", async () => {
    const s = await setup();
    env.INVOICE_ISSUER_NAME = "PT Qrave Teknologi";
    env.INVOICE_ISSUER_TAX_ID = "01.234.567.8-901.000";
    try {
      await s.pay();
    } finally {
      env.INVOICE_ISSUER_NAME = undefined;
      env.INVOICE_ISSUER_TAX_ID = undefined;
    }
    const [item] = (await s.owner.get(`${s.B}/subscription/invoices`)).body.data;
    const res = await s.owner.get(`${s.B}/subscription/invoices/${item.id}`);
    expect(res.body.data.issuer).toEqual({
      name: "PT Qrave Teknologi",
      address: null,
      taxId: "01.234.567.8-901.000",
    });
  });
});

describe("GET /businesses/:id/subscription/invoices", () => {
  it("OWNER & ADMIN melihat daftar + detail; staf outlet → 404", async () => {
    const s = await setup();
    await s.pay();
    await s.pay();

    const list = await s.owner.get(`${s.B}/subscription/invoices?pageSize=1`);
    expect(list.status).toBe(200);
    expect(list.body.meta).toMatchObject({ page: 1, pageSize: 1, total: 2 });
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0]).toMatchObject({ planCode: "BASIC", status: "PAID", total: "99000" });

    const admin = await createUser({ email: "admin@test.com" });
    await prisma.businessMember.create({ data: { businessId: s.businessId, userId: admin.id, role: "ADMIN" } });
    const { agent } = await loginAs("admin@test.com");
    const detail = await agent.get(`${s.B}/subscription/invoices/${list.body.data[0].id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data).toMatchObject({
      number: list.body.data[0].number,
      status: "PAID",
      issuer: null,
      billedTo: { name: "Kopi Senja", email: "owner@test.com" },
      item: { planCode: "BASIC", planName: "Basic", interval: "MONTHLY" },
      subtotal: "99000",
      discountAmount: "0",
      taxAmount: "0",
      total: "99000",
      payment: { provider: "midtrans", method: null },
    });

    const outlet = await createOutlet(s.businessId);
    const staff = await createUser({ email: "kasir@test.com" });
    await addOutletMember(outlet.id, staff.id, "CASHIER");
    const { agent: cashier } = await loginAs("kasir@test.com");
    expect((await cashier.get(`${s.B}/subscription/invoices`)).status).toBe(404); // bukan anggota business
  });

  it("invoice business lain → 404", async () => {
    const s1 = await setup();
    const s2 = await setup("owner2@test.com", "Bakso Mantap");
    await s2.pay();
    const other = await prisma.subscriptionInvoice.findFirstOrThrow();
    expect((await s1.owner.get(`${s1.B}/subscription/invoices/${other.id}`)).status).toBe(404);
    expect((await s1.owner.get(`${s1.B}/subscription/invoices`)).body.data).toEqual([]);
  });
});

describe("Aktivasi manual super admin", () => {
  it("PAID → pembayaran manual tercatat, invoice terbit, email ke OWNER", async () => {
    const s = await setup();
    const sa = await superAdmin();
    mail.mockClear();

    const paidAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const res = await sa.post(`/api/v1/admin/businesses/${s.businessId}/subscription`).send({
      mode: "PAID",
      planCode: "basic",
      interval: "MONTHLY",
      amount: 99000,
      method: "BANK_TRANSFER",
      paidAt,
      reference: "TRF-001",
    });
    expect(res.status).toBe(201);
    expect(res.body.data.currentPeriodEnd).not.toBeNull();
    expect(res.body.data.invoice.number).toBe(`INV/${thisMonth()}/00001`);

    const invoice = await prisma.subscriptionInvoice.findUniqueOrThrow({
      where: { id: res.body.data.invoice.id },
      include: { payment: true },
    });
    expect(invoice).toMatchObject({
      provider: "manual",
      paymentMethod: "BANK_TRANSFER",
      paymentReference: "TRF-001",
      paidAt: new Date(paidAt),
    });
    expect(invoice.payment.status).toBe("PAID");
    expect(subjects()).toEqual([`Pembayaran berhasil - ${env.APP_NAME}`]);

    // Detail lewat endpoint super admin.
    const detail = await sa.get(`/api/v1/admin/invoices/${invoice.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.payment).toMatchObject({ method: "BANK_TRANSFER", reference: "TRF-001" });
    const list = await sa.get(`/api/v1/admin/businesses/${s.businessId}/invoices`);
    expect(list.body.data.map((i: { id: string }) => i.id)).toEqual([invoice.id]);

    // Referensi yang sama tidak bisa dicatat dua kali.
    const dup = await sa.post(`/api/v1/admin/businesses/${s.businessId}/subscription`).send({
      mode: "PAID",
      planCode: "BASIC",
      interval: "MONTHLY",
      amount: 99000,
      method: "BANK_TRANSFER",
      paidAt,
      reference: "TRF-001",
    });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe("duplicate_payment_reference");
  });

  it("PAID dengan harga khusus → invoice mencatat nominal dibayar tanpa diskon", async () => {
    const s = await setup();
    const sa = await superAdmin();
    const res = await sa.post(`/api/v1/admin/businesses/${s.businessId}/subscription`).send({
      mode: "PAID",
      planCode: "PRO",
      interval: "YEARLY",
      amount: 2000000,
      method: "OTHER",
      paidAt: new Date().toISOString(),
    });
    expect(res.status).toBe(201);
    const invoice = await prisma.subscriptionInvoice.findUniqueOrThrow({ where: { id: res.body.data.invoice.id } });
    expect(invoice.subtotal.toString()).toBe("2000000");
    expect(invoice.discountAmount.toString()).toBe("0");
    expect(invoice.total.toString()).toBe("2000000");
  });

  it("validasi: FREE berbayar → 400, tanggal bayar di masa depan → 400, tanpa mode → 400", async () => {
    const s = await setup();
    const sa = await superAdmin();
    const path = `/api/v1/admin/businesses/${s.businessId}/subscription`;
    const paid = { mode: "PAID", interval: "MONTHLY", amount: 1000, method: "CASH", paidAt: new Date().toISOString() };

    const free = await sa.post(path).send({ ...paid, planCode: "FREE" });
    expect(free.status).toBe(400);
    expect(free.body.error.code).toBe("plan_price_not_payable");

    const future = await sa.post(path).send({
      ...paid,
      planCode: "BASIC",
      paidAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    });
    expect(future.status).toBe(400);
    expect(future.body.error.fields.paidAt).toBeDefined();

    expect((await sa.post(path).send({ planCode: "BASIC", interval: "MONTHLY" })).status).toBe(400);
    expect(await prisma.subscriptionPayment.count()).toBe(0);
  });

  it("COMPLIMENTARY → alasan wajib, tanpa pembayaran & invoice, alasan di audit log", async () => {
    const s = await setup();
    const sa = await superAdmin();
    const path = `/api/v1/admin/businesses/${s.businessId}/subscription`;

    expect((await sa.post(path).send({ mode: "COMPLIMENTARY", planCode: "PRO", interval: "MONTHLY" })).status).toBe(
      400,
    );

    mail.mockClear();
    const res = await sa
      .post(path)
      .send({ mode: "COMPLIMENTARY", planCode: "PRO", interval: "MONTHLY", reason: "Kompensasi gangguan layanan" });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ payment: null, invoice: null });
    expect(await prisma.subscriptionPayment.count()).toBe(0);
    expect(await prisma.subscriptionInvoice.count()).toBe(0);
    expect(mail).not.toHaveBeenCalled();

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "subscription.activate-manual" } });
    expect(audit.description).toBe("Kompensasi gangguan layanan");
  });
});
