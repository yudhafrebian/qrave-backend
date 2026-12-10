import { prisma } from "../../config/prisma";
import type { Prisma } from "../../generated/prisma/client";

// Semua query Prisma modul billing (pembayaran langganan) ada di sini.
type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

// Harga yang bisa dibeli: harga aktif dari paket aktif.
export const findPayablePrice = (planPriceId: string) =>
  prisma.planPrice.findFirst({
    where: { id: planPriceId, active: true, plan: { active: true } },
    select: {
      id: true,
      planId: true,
      interval: true,
      amount: true,
      discountAmount: true,
      currency: true,
      plan: { select: { code: true, name: true } },
    },
  });

export const createSubscription = (
  tx: Tx,
  data: Prisma.SubscriptionUncheckedCreateInput,
) => tx.subscription.create({ data });

export const createPayment = (
  tx: Tx,
  data: Prisma.SubscriptionPaymentUncheckedCreateInput,
) => tx.subscriptionPayment.create({ data });

// Midtrans gagal membuat transaksi → tutup checkout supaya tidak menggantung.
export const failCheckout = (paymentId: string, subscriptionId: string) =>
  prisma.$transaction([
    prisma.subscriptionPayment.update({
      where: { id: paymentId },
      data: { status: "FAILED" },
    }),
    prisma.subscription.update({
      where: { id: subscriptionId },
      data: { status: "CANCELLED", cancelledAt: new Date() },
    }),
  ]);

// Bentuk pembayaran untuk response API.
const paymentSelect = {
  id: true,
  amount: true,
  currency: true,
  status: true,
  provider: true,
  paidAt: true,
  expiresAt: true,
  createdAt: true,
  // Terisi setelah lunas.
  invoice: { select: { id: true, number: true } },
  subscription: {
    select: {
      id: true,
      status: true,
      currentPeriodStart: true,
      currentPeriodEnd: true,
      plan: { select: { code: true, name: true } },
      planPrice: { select: { interval: true } },
    },
  },
} satisfies Prisma.SubscriptionPaymentSelect;

// Pencarian by id SELALU ikut memfilter businessId.
export const findPaymentForBusiness = (businessId: string, paymentId: string) =>
  prisma.subscriptionPayment.findFirst({
    where: { id: paymentId, subscription: { businessId } },
    select: paymentSelect,
  });

// ---------------------------------------------------------------------------
// Dipakai saat menerapkan status dari gateway (webhook / sinkron)
// ---------------------------------------------------------------------------

// Kunci row pembayaran: webhook & sinkron yang datang bersamaan antre di sini.
export const lockPayment = (tx: Tx, paymentId: string) =>
  tx.$queryRaw`SELECT "id" FROM "SubscriptionPayment" WHERE "id" = ${paymentId}::uuid FOR UPDATE`;

export const findPaymentById = (db: Db, paymentId: string) =>
  db.subscriptionPayment.findUnique({
    where: { id: paymentId },
    select: {
      id: true,
      status: true,
      amount: true,
      subscription: { select: { id: true, businessId: true } },
    },
  });

export const updatePayment = (
  tx: Tx,
  paymentId: string,
  data: Prisma.SubscriptionPaymentUncheckedUpdateInput,
) => tx.subscriptionPayment.update({ where: { id: paymentId }, data });

export const cancelPendingSubscription = (
  tx: Tx,
  subscriptionId: string,
  at: Date,
) =>
  tx.subscription.updateMany({
    where: { id: subscriptionId, status: "PENDING" },
    data: { status: "CANCELLED", cancelledAt: at },
  });
