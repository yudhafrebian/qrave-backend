import { prisma } from "../../config/prisma";
import type { Prisma } from "../../generated/prisma/client";

// Semua query Prisma modul payment ada di sini.
// Pencarian by id SELALU ikut memfilter outletId.
type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

// Kunci row order sampai transaction selesai: dua kasir yang menekan
// "bayar" bersamaan untuk order yang sama akan antre di sini.
export const lockOrder = (tx: Tx, orderId: string) =>
  tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId}::uuid FOR UPDATE`;

export const findOrder = (db: Db, outletId: string, orderId: string) =>
  db.order.findFirst({
    where: { id: orderId, outletId },
    select: {
      id: true,
      orderNumber: true,
      status: true,
      total: true,
      tableId: true,
    },
  });

export const countPaidPayments = (db: Db, orderId: string) =>
  db.payment.count({ where: { orderId, status: "PAID" } });

export const createPayment = (
  tx: Tx,
  data: Prisma.PaymentUncheckedCreateInput,
) => tx.payment.create({ data });

export const findPayment = (db: Db, outletId: string, paymentId: string) =>
  db.payment.findFirst({
    where: { id: paymentId, outletId },
    include: {
      order: { select: { id: true, status: true, refundedAmount: true } },
    },
  });

export const setPaymentStatus = (
  tx: Tx,
  paymentId: string,
  data: Prisma.PaymentUncheckedUpdateInput,
) => tx.payment.update({ where: { id: paymentId }, data });

// Order QR yang dibayar di kasir: PENDING_PAYMENT → PLACED (masuk dapur).
export const placePendingOrder = (tx: Tx, orderId: string) =>
  tx.order.updateMany({
    where: { id: orderId, status: "PENDING_PAYMENT" },
    data: { status: "PLACED" },
  });

export const cancelOrder = (tx: Tx, orderId: string) =>
  tx.order.update({ where: { id: orderId }, data: { status: "CANCELLED" } });

// ---------------------------------------------------------------------------
// Pembayaran online (Midtrans) oleh pelanggan
// ---------------------------------------------------------------------------

export const updatePayment = (
  db: Db,
  paymentId: string,
  data: Prisma.PaymentUncheckedUpdateInput,
) => db.payment.update({ where: { id: paymentId }, data });

// Checkout yang masih bisa dipakai ulang: PENDING, sudah punya link Snap,
// dan masih berlaku setidaknya sampai `validUntil`.
export const findReusableCheckout = (db: Db, orderId: string, validUntil: Date) =>
  db.payment.findFirst({
    where: {
      orderId,
      status: "PENDING",
      provider: { not: null },
      checkoutUrl: { not: null },
      expiresAt: { gt: validUntil },
    },
    orderBy: { createdAt: "desc" },
  });

export const findPaymentById = (db: Db, paymentId: string) =>
  db.payment.findUnique({
    where: { id: paymentId },
    select: {
      id: true,
      orderId: true,
      outletId: true,
      status: true,
      amount: true,
      provider: true,
      gatewayMerchantId: true,
      expiresAt: true,
      refundRequiredAt: true,
      refundedAt: true,
      outlet: { select: { businessId: true } },
    },
  });

export const findLatestOnlinePayment = (db: Db, orderId: string) =>
  db.payment.findFirst({
    where: { orderId, provider: { not: null } },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      status: true,
      method: true,
      amount: true,
      provider: true,
      gatewayMerchantId: true,
      expiresAt: true,
      paidAt: true,
    },
  });

export const findPendingOnlinePayments = (db: Db, orderId: string) =>
  db.payment.findMany({
    where: { orderId, status: "PENDING", provider: { not: null } },
    select: { id: true, provider: true, gatewayMerchantId: true, expiresAt: true },
  });

// Order dibayar / dibatalkan di kasir → checkout online yang masih PENDING ditutup.
// Mengembalikan id & provider-nya supaya transaksi di gateway bisa dibatalkan setelah commit.
export const closePendingOnlinePayments = async (tx: Tx, orderId: string) => {
  const pending = await tx.payment.findMany({
    where: { orderId, status: "PENDING", provider: { not: null } },
    select: { id: true, provider: true },
  });
  if (pending.length > 0) {
    await tx.payment.updateMany({
      where: { id: { in: pending.map((p) => p.id) } },
      data: { status: "CANCELLED" },
    });
  }
  return pending;
};

// ---------------------------------------------------------------------------
// Refund tunai (item dibatalkan setelah order lunas)
// ---------------------------------------------------------------------------

export const findOrderForCashRefund = (db: Db, outletId: string, orderId: string) =>
  db.order.findFirst({
    where: { id: orderId, outletId },
    select: {
      id: true,
      status: true,
      total: true,
      refundedAmount: true,
      discountAmount: true,
      discountType: true,
      discountRate: true,
      taxMode: true,
      taxRate: true,
      serviceChargeMode: true,
      serviceChargeRate: true,
      items: {
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          productName: true,
          variantName: true,
          quantity: true,
          unitPrice: true,
          voidedAt: true,
        },
      },
      payments: { where: { status: "PAID" }, select: { id: true } },
    },
  });

export const createCashRefund = (
  tx: Tx,
  data: Prisma.CashRefundUncheckedCreateInput,
) => tx.cashRefund.create({ data });

export const voidOrderItems = (
  tx: Tx,
  orderItemIds: string[],
  cashRefundId: string,
  at: Date,
) =>
  tx.orderItem.updateMany({
    where: { id: { in: orderItemIds }, voidedAt: null },
    data: { voidedAt: at, cashRefundId },
  });

export const addOrderRefund = (
  tx: Tx,
  orderId: string,
  amount: Prisma.Decimal,
  cancel: boolean,
) =>
  tx.order.update({
    where: { id: orderId },
    data: {
      refundedAmount: { increment: amount },
      ...(cancel ? { status: "CANCELLED" as const } : {}),
    },
    select: { id: true, status: true, total: true, refundedAmount: true },
  });

// Masih ada item yang ditandai dapur tidak tersedia & belum dibatalkan?
export const hasUnresolvedUnavailableItems = async (db: Db, orderId: string) =>
  (await db.orderItem.count({
    where: { orderId, unavailableAt: { not: null }, voidedAt: null },
  })) > 0;
