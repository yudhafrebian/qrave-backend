import type { Prisma } from "../../generated/prisma/client";
import type { prisma } from "../../config/prisma";

type Db = typeof prisma | Prisma.TransactionClient;
type Tx = Prisma.TransactionClient;

export const findReceiptSetting = (db: Db, outletId: string) =>
  db.outletReceiptSetting.findUnique({ where: { outletId } });

export const upsertReceiptSetting = (
  tx: Tx,
  outletId: string,
  data: { header: string | null; footer: string | null; paperWidth: number; taxId: string | null },
) =>
  tx.outletReceiptSetting.upsert({
    where: { outletId },
    create: { outletId, ...data },
    update: data,
  });

// Identitas outlet yang tercetak di struk.
const outletForPrint = {
  name: true,
  address: true,
  phone: true,
  timezone: true,
  business: { select: { name: true } },
} satisfies Prisma.OutletSelect;

export const findOutletForPrint = (db: Db, outletId: string) =>
  db.outlet.findUniqueOrThrow({ where: { id: outletId }, select: outletForPrint });

// Semua yang dibutuhkan struk & slip dapur dalam satu query.
export const findOrderForPrint = (db: Db, outletId: string, orderId: string) =>
  db.order.findFirst({
    where: { id: orderId, outletId },
    select: {
      id: true,
      orderNumber: true,
      orderType: true,
      source: true,
      status: true,
      customerName: true,
      notes: true,
      createdAt: true,
      subtotal: true,
      discountAmount: true,
      discountType: true,
      discountRate: true,
      discountReason: true,
      taxMode: true,
      taxName: true,
      taxRate: true,
      taxAmount: true,
      serviceChargeMode: true,
      serviceChargeName: true,
      serviceChargeRate: true,
      serviceChargeAmount: true,
      total: true,
      refundedAmount: true,
      receiptPrintCount: true,
      table: { select: { name: true } },
      createdBy: { select: { name: true } },
      outlet: { select: outletForPrint },
      items: {
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          productName: true,
          variantName: true,
          quantity: true,
          unitPrice: true,
          subtotal: true,
          notes: true,
          unavailableAt: true,
          voidedAt: true,
          cashRefundId: true,
          modifiers: { orderBy: { createdAt: "asc" }, select: { name: true } },
        },
      },
      payments: {
        where: { status: "PAID" },
        take: 1,
        select: {
          method: true,
          amount: true,
          cashReceived: true,
          changeAmount: true,
          paidAt: true,
          recordedBy: { select: { name: true } },
        },
      },
    },
  });

export type OrderForPrint = NonNullable<Awaited<ReturnType<typeof findOrderForPrint>>>;

// Naikkan hitungan cetak secara atomik (klik dobel tetap terhitung benar).
export const incrementReceiptPrintCount = (tx: Tx, orderId: string) =>
  tx.order.update({
    where: { id: orderId },
    data: { receiptPrintCount: { increment: 1 } },
    select: { receiptPrintCount: true },
  });
