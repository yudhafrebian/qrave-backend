import { env } from "../../config/env";
import { prisma } from "../../config/prisma";
import type { Prisma } from "../../generated/prisma/client";
import { businessDate } from "../../lib/counter";
import { logger } from "../../lib/logger";
import { money } from "../../lib/money";
import { notifyBusinessOwners, rupiah } from "../../lib/notify";
import { paginated, toSkipTake, type PaginationQuery } from "../../lib/pagination";
import { ensureFound } from "../../lib/tenant-guard";

// Invoice langganan. Dibuat HANYA saat pembayaran lunas, di dalam transaction yang sama
// dengan aktivasi paket, satu invoice per SubscriptionPayment. Lihat doc 22 bagian Invoice.

type Tx = Prisma.TransactionClient;

// Nomor invoice direset tiap bulan menurut WIB.
export const INVOICE_TIMEZONE = "Asia/Jakarta";

// Increment atomic (INSERT ... ON CONFLICT), aman untuk pembayaran yang lunas bersamaan.
// Nomor terpakai hanya bila transaction commit, jadi tidak ada lubang dari checkout gagal.
const nextInvoiceNumber = async (tx: Tx, at: Date) => {
  const period = businessDate(INVOICE_TIMEZONE, at).slice(0, 7); // "2026-12"
  const rows = await tx.$queryRaw<{ lastValue: number }[]>`
    INSERT INTO "InvoiceCounter" ("period", "lastValue", "updatedAt")
    VALUES (${period}, 1, now())
    ON CONFLICT ("period")
    DO UPDATE SET "lastValue" = "InvoiceCounter"."lastValue" + 1, "updatedAt" = now()
    RETURNING "lastValue"
  `;
  // "2026-12", 1 → "INV/2026/12/00001"
  return `INV/${period.replace("-", "/")}/${String(rows[0]!.lastValue).padStart(5, "0")}`;
};

// Buat invoice untuk pembayaran yang BARU SAJA menjadi PAID (paket sudah diaktifkan).
// Idempoten: pembayaran yang sudah punya invoice dikembalikan apa adanya.
export const issueInvoice = async (tx: Tx, paymentId: string, now = new Date()) => {
  const existing = await tx.subscriptionInvoice.findUnique({ where: { paymentId } });
  if (existing) return existing;

  const payment = await tx.subscriptionPayment.findUniqueOrThrow({
    where: { id: paymentId },
    select: {
      id: true,
      amount: true,
      currency: true,
      provider: true,
      providerReference: true,
      method: true,
      paidAt: true,
      subscription: {
        select: {
          amount: true,
          discountAmount: true,
          currentPeriodStart: true,
          currentPeriodEnd: true,
          plan: { select: { code: true, name: true } },
          planPrice: { select: { interval: true } },
          business: {
            select: {
              id: true,
              name: true,
              legalName: true,
              address: true,
              email: true,
              members: {
                where: { role: "OWNER" },
                orderBy: { createdAt: "asc" },
                take: 1,
                select: { user: { select: { email: true } } },
              },
            },
          },
        },
      },
    },
  });
  const sub = payment.subscription;
  const business = sub.business;

  // Checkout gateway: harga paket - diskon = nominal dibayar → rinci di invoice.
  // Manual dengan nominal lain (harga khusus): invoice mencatat nominal yang dibayar saja.
  const listed = money(sub.amount).minus(sub.discountAmount).equals(payment.amount);

  return tx.subscriptionInvoice.create({
    data: {
      number: await nextInvoiceNumber(tx, now),
      paymentId: payment.id,
      businessId: business.id,
      issuedAt: now,
      issuerName: env.INVOICE_ISSUER_NAME ?? null,
      issuerAddress: env.INVOICE_ISSUER_ADDRESS ?? null,
      issuerTaxId: env.INVOICE_ISSUER_TAX_ID ?? null,
      billedName: business.legalName ?? business.name,
      billedAddress: business.address,
      billedEmail: business.email ?? business.members[0]?.user.email ?? null,
      planCode: sub.plan.code,
      planName: sub.plan.name,
      interval: sub.planPrice.interval,
      periodStart: sub.currentPeriodStart,
      periodEnd: sub.currentPeriodEnd,
      subtotal: listed ? sub.amount : payment.amount,
      discountAmount: listed ? sub.discountAmount : 0,
      taxAmount: 0, // PPN belum dihitung
      total: payment.amount,
      currency: payment.currency,
      provider: payment.provider ?? "manual",
      paymentMethod: payment.method,
      paymentReference: payment.providerReference,
      paidAt: payment.paidAt ?? now,
    },
  });
};

// ---------------------------------------------------------------------------
// Email "Pembayaran berhasil" (best effort, panggil SETELAH commit)
// ---------------------------------------------------------------------------

const dateFmt = new Intl.DateTimeFormat("id-ID", {
  timeZone: INVOICE_TIMEZONE,
  day: "numeric",
  month: "short",
  year: "numeric",
});
const dateTimeFmt = new Intl.DateTimeFormat("id-ID", {
  timeZone: INVOICE_TIMEZONE,
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
const intervalLabel = (interval: string) => (interval === "YEARLY" ? "Tahunan" : "Bulanan");

type InvoiceRow = Awaited<ReturnType<typeof issueInvoice>>;

export const sendInvoiceEmail = async (invoice: InvoiceRow) => {
  try {
    const period =
      invoice.periodStart && invoice.periodEnd
        ? `${dateFmt.format(invoice.periodStart)} - ${dateFmt.format(invoice.periodEnd)}`
        : "-";
    const lines = [
      "Pembayaran langganan sudah kami terima. Terima kasih.",
      `No. invoice: ${invoice.number}`,
      `Paket: ${invoice.planName} (${intervalLabel(invoice.interval)})`,
      `Periode: ${period}`,
    ];
    if (money(invoice.discountAmount).gt(0)) {
      lines.push(`Harga: ${rupiah(invoice.subtotal)}`, `Diskon: ${rupiah(invoice.discountAmount)}`);
    }
    lines.push(
      `Total dibayar: ${rupiah(invoice.total)}`,
      `Tanggal bayar: ${dateTimeFmt.format(invoice.paidAt)} WIB`,
      "Invoice lengkap bisa dilihat dan diunduh di menu Langganan.",
    );
    await notifyBusinessOwners(invoice.businessId, "Pembayaran berhasil", lines);
  } catch (err) {
    logger.warn({ err, invoiceId: invoice.id }, "invoice: gagal kirim email");
  }
};

// ---------------------------------------------------------------------------
// Baca invoice (OWNER/ADMIN business, super admin)
// ---------------------------------------------------------------------------

const invoiceSelect = {
  id: true,
  number: true,
  issuedAt: true,
  issuerName: true,
  issuerAddress: true,
  issuerTaxId: true,
  billedName: true,
  billedAddress: true,
  billedEmail: true,
  planCode: true,
  planName: true,
  interval: true,
  periodStart: true,
  periodEnd: true,
  subtotal: true,
  discountAmount: true,
  taxAmount: true,
  total: true,
  currency: true,
  provider: true,
  paymentMethod: true,
  paymentReference: true,
  paidAt: true,
  businessId: true,
  payment: { select: { id: true, status: true } },
} satisfies Prisma.SubscriptionInvoiceSelect;

type InvoiceDetailRow = Prisma.SubscriptionInvoiceGetPayload<{ select: typeof invoiceSelect }>;

const presentInvoice = (i: InvoiceDetailRow) => ({
  id: i.id,
  number: i.number,
  // PAID, atau REFUNDED bila pembayarannya di-refund setelah invoice terbit.
  status: i.payment.status,
  issuedAt: i.issuedAt,
  issuer: i.issuerName
    ? { name: i.issuerName, address: i.issuerAddress, taxId: i.issuerTaxId }
    : null,
  billedTo: { name: i.billedName, address: i.billedAddress, email: i.billedEmail },
  item: {
    planCode: i.planCode,
    planName: i.planName,
    interval: i.interval,
    periodStart: i.periodStart,
    periodEnd: i.periodEnd,
  },
  subtotal: i.subtotal,
  discountAmount: i.discountAmount,
  taxAmount: i.taxAmount,
  total: i.total,
  currency: i.currency,
  payment: {
    id: i.payment.id,
    provider: i.provider,
    method: i.paymentMethod,
    reference: i.paymentReference,
    paidAt: i.paidAt,
  },
});

export const listInvoices = async (businessId: string, query: PaginationQuery) => {
  const where = { businessId };
  const [rows, total] = await Promise.all([
    prisma.subscriptionInvoice.findMany({
      where,
      orderBy: [{ issuedAt: "desc" }, { number: "desc" }],
      ...toSkipTake(query),
      select: {
        id: true,
        number: true,
        issuedAt: true,
        planCode: true,
        planName: true,
        interval: true,
        periodStart: true,
        periodEnd: true,
        total: true,
        currency: true,
        payment: { select: { status: true } },
      },
    }),
    prisma.subscriptionInvoice.count({ where }),
  ]);
  const items = rows.map(({ payment, ...r }) => ({ ...r, status: payment.status }));
  return paginated(items, total, query);
};

// Pencarian by id SELALU ikut memfilter businessId (kecuali super admin).
export const getInvoice = async (invoiceId: string, businessId?: string) =>
  presentInvoice(
    ensureFound(
      await prisma.subscriptionInvoice.findFirst({
        where: { id: invoiceId, ...(businessId ? { businessId } : {}) },
        select: invoiceSelect,
      }),
    ),
  );
