import { prisma } from "../../config/prisma";
import type { Prisma } from "../../generated/prisma/client";
import type { PaymentMethod } from "../../generated/prisma/enums";
import { writeAudit, type AuditMeta } from "../../lib/audit";
import { HttpError, notFoundError } from "../../lib/errors";
import {
  claimIdempotencyKey,
  findStoredResponse,
  saveIdempotentResponse,
  type Idempotency,
} from "../../lib/idempotency";
import { logger } from "../../lib/logger";
import {
  getGateway,
  toGatewayReference,
  type GatewayStatus,
} from "../../lib/payment-gateway";
import { money, ZERO } from "../../lib/money";
import { repriceOrder } from "../order/order.pricing";
import { ensureFound } from "../../lib/tenant-guard";
import { getEntitlement } from "../plan/plan.service";
import { resolvePublicTable } from "../table/table.service";
import { resolveOrderCheckout } from "../piti-sub-merchant/order-merchant";
import { emitToCashier } from "../../realtime/socket";
import { currentShiftId, requireOpenShift } from "../shift/shift.service";
import {
  MANUAL_METHODS,
  type CashRefundInput,
  type RecordPaymentInput,
  type RefundPaymentInput,
} from "./payment.schema";
import * as repo from "./payment.repository";
import {
  cancelTicketItemsForOrderItems,
  cancelTicketsForOrder,
  createTicketForOrder,
  publishOrderTickets,
} from "../kitchen/kitchen.service";
import {
  creditOnlinePayment,
  debitRefundedPayment,
} from "../balance/balance.service";
import { publishStockEvents, returnOrderStock } from "../stock/stock.service";

// Outlet yang sedang diakses (dari req.outlet).
export type OutletRef = { id: string; businessId: string; timezone: string };

// Status order yang masih boleh dibayar.
const PAYABLE = [
  "PENDING_PAYMENT",
  "PLACED",
  "IN_PREPARATION",
  "READY",
  "SERVED",
];

// ---------------------------------------------------------------------------
// Catat pembayaran manual (lunas sekaligus, tanpa split bill)
// ---------------------------------------------------------------------------

type RecordedPayment = {
  payment: Awaited<ReturnType<typeof repo.createPayment>>;
  order: { id: string; orderNumber: string; status: string };
};

export const recordPayment = async (
  outlet: OutletRef,
  orderId: string,
  input: RecordPaymentInput,
  actor: { userId: string; meta: AuditMeta },
  idem: Idempotency | null = null,
): Promise<RecordedPayment> => {
  // Request ulang (mis. koneksi putus setelah tercatat): jawab dari simpanan,
  // bukan 409 order_already_paid.
  const stored = await findStoredResponse<RecordedPayment>(idem);
  if (stored) return stored;

  const result = await prisma.$transaction(async (tx) => {
    const replay = await claimIdempotencyKey<RecordedPayment>(tx, idem);
    if (replay) return { replay };
    // Lock dulu, baru baca: request paralel untuk order yang sama antre di sini.
    await repo.lockOrder(tx, orderId);
    const order = ensureFound(await repo.findOrder(tx, outlet.id, orderId));

    if (!PAYABLE.includes(order.status)) {
      throw new HttpError(
        409,
        "order_not_payable",
        { status: [order.status] },
        `Order with status ${order.status} cannot be paid`,
      );
    }
    // Aturan "1 order = 1 payment PAID" juga dijaga partial unique index di database.
    if ((await repo.countPaidPayments(tx, orderId)) > 0) {
      throw new HttpError(
        409,
        "order_already_paid",
        undefined,
        "Order is already paid",
      );
    }
    // Dapur menandai item tidak tersedia: hapus dulu item itu (void-items) supaya
    // pelanggan tidak membayar menu yang tidak bisa dibuat.
    if (await repo.hasUnresolvedUnavailableItems(tx, orderId)) {
      throw new HttpError(
        409,
        "order_needs_attention",
        undefined,
        "Remove unavailable items before recording the payment",
      );
    }

    // Tunai: uang diterima harus cukup, kembalian dihitung server.
    let cashReceived = null;
    let changeAmount = null;
    if (input.method === "CASH") {
      cashReceived = money(input.cashReceived!);
      if (cashReceived.lessThan(order.total)) {
        throw new HttpError(
          400,
          "insufficient_cash",
          { cashReceived: [`minimum_${order.total.toString()}`] },
          "Cash received is less than the order total",
        );
      }
      changeAmount = cashReceived.minus(order.total);
    }

    // Tunai masuk ke laci → wajib ada shift kasir yang buka. Non-tunai ikut dicatat
    // ke shift bila ada (untuk rekap shift).
    const shiftId =
      input.method === "CASH"
        ? await requireOpenShift(tx, outlet.id)
        : await currentShiftId(tx, outlet.id);

    const now = new Date();
    const payment = await repo.createPayment(tx, {
      outletId: outlet.id,
      orderId,
      shiftId,
      recordedById: actor.userId,
      method: input.method,
      status: "PAID",
      amount: order.total,
      cashReceived,
      changeAmount,
      notes: input.notes ?? null,
      paidAt: now,
    });

    // Pelanggan sempat membuka checkout online tapi akhirnya bayar di kasir.
    const closedOnline = await repo.closePendingOnlinePayments(tx, orderId);

    // Order QR yang dibayar di kasir langsung masuk dapur.
    const { count: placed } = await repo.placePendingOrder(tx, orderId);

    if (placed > 0) await createTicketForOrder(tx, outlet.id, orderId);

    await writeAudit(tx, {
      ...actor.meta,
      action: "payment.record",
      entity: "Payment",
      entityId: payment.id,
      businessId: outlet.businessId,
      outletId: outlet.id,
      newValues: {
        orderId,
        method: payment.method,
        amount: payment.amount,
        orderPlaced: placed > 0,
      },
    });

    const response: RecordedPayment = {
      payment,
      order: {
        id: order.id,
        orderNumber: order.orderNumber,
        status: placed > 0 ? "PLACED" : order.status,
      },
    };
    await saveIdempotentResponse(tx, idem, response);
    return { placed: placed > 0, closedOnline, response };
  });

  if ("replay" in result) return result.replay!;
  if (result.placed) await publishOrderTickets(outlet.id, orderId);
  await cancelAtGateway(result.closedOnline);
  return result.response;
};

// ---------------------------------------------------------------------------
// Refund penuh pembayaran manual → order dibatalkan
// ---------------------------------------------------------------------------

// Uang dikembalikan di kasir; sistem hanya mencatat. Refund lewat gateway = P5b.
// Order langsung CANCELLED apa pun statusnya (pengecualian dari state machine).
export const refundPayment = async (
  outlet: OutletRef,
  paymentId: string,
  { reason, returnStock }: RefundPaymentInput,
  meta: AuditMeta,
) => {
  const result = await prisma.$transaction(async (tx) => {
    const found = await repo.findPayment(tx, outlet.id, paymentId);
    if (!found) throw notFoundError();
    await repo.lockOrder(tx, found.orderId);

    // Baca ulang setelah lock supaya status terbaru.
    const payment = ensureFound(
      await repo.findPayment(tx, outlet.id, paymentId),
    );
    if (payment.status !== "PAID") {
      throw new HttpError(
        409,
        "payment_not_refundable",
        { status: [payment.status] },
        "Only paid payments can be refunded",
      );
    }
    if (
      !(MANUAL_METHODS as readonly string[]).includes(payment.method) ||
      payment.provider
    ) {
      throw new HttpError(
        409,
        "payment_not_refundable",
        undefined,
        "Gateway payments must be refunded through the gateway",
      );
    }

    // Sebagian item sudah direfund tunai → refund penuh akan mengembalikan uang dua kali.
    // Sisa item dikembalikan lewat refund tunai juga.
    if (money(payment.order.refundedAmount).greaterThan(0)) {
      throw new HttpError(
        409,
        "order_partially_refunded",
        undefined,
        "Some items were already refunded in cash; refund the remaining items in cash",
      );
    }

    // Uang tunai dikembalikan dari laci shift yang sedang buka.
    const refundShiftId =
      payment.method === "CASH" ? await requireOpenShift(tx, outlet.id) : null;
    const refunded = await repo.setPaymentStatus(tx, payment.id, {
      status: "REFUNDED",
      refundShiftId,
    });
    if (payment.order.status !== "CANCELLED")
      await repo.cancelOrder(tx, payment.orderId);

    await cancelTicketsForOrder(tx, payment.orderId);
    const stockEvents = returnStock
      ? await returnOrderStock(tx, outlet, payment.orderId, { userId: meta.userId, reason })
      : null;

    await writeAudit(tx, {
      ...meta,
      action: "payment.refund",
      entity: "Payment",
      entityId: payment.id,
      businessId: outlet.businessId,
      outletId: outlet.id,
      oldValues: { status: "PAID", orderStatus: payment.order.status },
      newValues: {
        status: "REFUNDED",
        orderStatus: "CANCELLED",
        ...(returnStock ? { returnStock } : {}),
      },
      description: reason,
    });
    return {
      stockEvents,
      response: {
        payment: refunded,
        order: { id: payment.orderId, status: "CANCELLED" },
      },
    };
  });

  // Setelah commit: layar dapur menghapus tiket yang di-refund.
  await publishOrderTickets(outlet.id, result.response.order.id);
  if (result.stockEvents) await publishStockEvents(outlet, result.stockEvents);
  return result.response;
};

// ---------------------------------------------------------------------------
// Refund tunai di kasir (MANAGER): item dibatalkan setelah order lunas,
// mis. menu ternyata habis. Uang dikembalikan dari laci kasir.
//
// - Pembayaran aslinya tetap PAID (online maupun kasir); saldo online outlet tidak
//   berubah, karena uangnya keluar dari laci, bukan dari payment gateway.
// - Nominal refund = total sebelum - total item yang tersisa (dihitung ulang dengan
//   pajak, service charge, dan diskon order). Item terakhir mengembalikan seluruh
//   sisanya, jadi jumlah semua refund tidak pernah melebihi yang dibayar.
// - Semua item batal → order CANCELLED.
// ---------------------------------------------------------------------------


export const createCashRefund = async (
  outlet: OutletRef,
  orderId: string,
  input: CashRefundInput,
  meta: AuditMeta,
  idem: Idempotency | null = null,
) => {
  // Request ulang: uang tidak boleh keluar dari laci dua kali.
  const stored = await findStoredResponse<CashRefundResult>(idem);
  if (stored) return stored;

  const result = await prisma.$transaction(async (tx) => {
    const replay = await claimIdempotencyKey<CashRefundResult>(tx, idem);
    if (replay) return { replay };
    await repo.lockOrder(tx, orderId);
    const order = ensureFound(
      await repo.findOrderForCashRefund(tx, outlet.id, orderId),
    );
    if (order.payments.length === 0 || order.status === "CANCELLED") {
      throw new HttpError(
        409,
        "order_not_refundable",
        { status: [order.status] },
        "Only paid orders can be refunded in cash",
      );
    }

    const live = order.items.filter((i) => !i.voidedAt);
    let targets = live;
    if (input.itemIds) {
      const byId = new Map(order.items.map((i) => [i.id, i]));
      targets = input.itemIds.map((id) => {
        const item = byId.get(id);
        if (!item) {
          throw new HttpError(404, "order_item_not_found", { itemIds: [id] }, "Order item not found");
        }
        if (item.voidedAt) {
          throw new HttpError(409, "item_already_voided", { itemIds: [id] }, "Item is already refunded");
        }
        return item;
      });
    }
    const targetIds = new Set(targets.map((i) => i.id));
    const remaining = live.filter((i) => !targetIds.has(i.id));

    const before = money(order.total).minus(order.refundedAmount);
    const after = repriceOrder(order, remaining).total;
    const amount = before.greaterThan(after) ? before.minus(after) : ZERO;
    const now = new Date();

    // Uang keluar dari laci → wajib ada shift kasir yang buka.
    const shiftId = await requireOpenShift(tx, outlet.id);
    const refund = await repo.createCashRefund(tx, {
      outletId: outlet.id,
      orderId,
      shiftId,
      amount,
      reason: input.reason,
      createdById: meta.userId ?? null,
      createdAt: now,
    });
    await repo.voidOrderItems(tx, [...targetIds], refund.id, now);
    const updated = await repo.addOrderRefund(tx, orderId, amount, remaining.length === 0);

    if (remaining.length === 0) await cancelTicketsForOrder(tx, orderId);
    else await cancelTicketItemsForOrderItems(tx, orderId, [...targetIds]);
    const stockEvents = input.returnStock
      ? await returnOrderStock(tx, outlet, orderId, {
          itemIds: [...targetIds],
          userId: meta.userId,
          reason: input.reason,
        })
      : null;

    await writeAudit(tx, {
      ...meta,
      action: "order.cash-refund",
      entity: "Order",
      entityId: orderId,
      businessId: outlet.businessId,
      outletId: outlet.id,
      oldValues: { status: order.status, refundedAmount: order.refundedAmount },
      newValues: {
        status: updated.status,
        refundedAmount: updated.refundedAmount,
        amount,
        itemIds: [...targetIds],
        ...(input.returnStock ? { returnStock: true } : {}),
      },
      description: input.reason,
    });

    const response = {
      refund: {
        id: refund.id,
        amount: refund.amount,
        reason: refund.reason,
        createdAt: refund.createdAt,
        items: targets.map((i) => ({
          id: i.id,
          productName: i.productName,
          variantName: i.variantName,
          quantity: i.quantity,
        })),
      },
      order: updated,
    };
    await saveIdempotentResponse(tx, idem, response);
    return { response, stockEvents };
  });
  if ("replay" in result) return result.replay!;

  // Setelah commit: layar dapur menghapus item / tiket yang batal,
  // layar kasir lain memperbarui tanda "perlu ditindaklanjuti".
  const { response } = result;
  if (result.stockEvents) await publishStockEvents(outlet, result.stockEvents);
  await publishOrderTickets(outlet.id, orderId);
  emitToCashier(outlet.id, "cashier:order-refunded", {
    orderId,
    refundId: response.refund.id,
    amount: response.refund.amount,
    orderStatus: response.order.status,
    needsAttention: await repo.hasUnresolvedUnavailableItems(prisma, orderId),
  });
  return response;
};

type CashRefundResult = {
  refund: {
    id: string;
    amount: Prisma.Decimal;
    reason: string;
    createdAt: Date;
    items: { id: string; productName: string; variantName: string | null; quantity: number }[];
  };
  order: Awaited<ReturnType<typeof repo.addOrderRefund>>;
};

// ---------------------------------------------------------------------------
// Pembayaran online oleh pelanggan (QR meja → Midtrans Snap)
// ---------------------------------------------------------------------------

// Checkout & halaman Snap berlaku 15 menit.
export const ONLINE_CHECKOUT_MINUTES = 15;
// Checkout lama dipakai ulang hanya bila sisa waktunya masih ≥ 1 menit.
const REUSE_MARGIN_MS = 60 * 1000;
// Toleransi jam server vs Midtrans sebelum checkout dianggap kedaluwarsa.
const EXPIRY_GRACE_MS = 2 * 60 * 1000;

// Order harus milik meja dari token QR (sama seperti GET order publik).
const findPublicOrder = async (qrToken: string, orderId: string) => {
  const table = await resolvePublicTable(qrToken);
  const order = await repo.findOrder(prisma, table.outlet.id, orderId);
  if (!order || order.tableId !== table.id) throw notFoundError();
  return { table, order };
};

const toCheckout = (p: {
  id: string;
  amount: Prisma.Decimal;
  expiresAt: Date | null;
  checkoutToken: string | null;
  checkoutUrl: string | null;
}) => ({
  paymentId: p.id,
  amount: p.amount,
  expiresAt: p.expiresAt,
  snapToken: p.checkoutToken,
  redirectUrl: p.checkoutUrl,
});

// Pelanggan menekan "Bayar online". Checkout yang masih berlaku dipakai ulang
// (popup ditutup lalu dibuka lagi tidak membuat transaksi baru).
export const startOnlinePayment = async (
  qrToken: string,
  orderId: string,
  meta: AuditMeta,
) => {
  const { table } = await findPublicOrder(qrToken, orderId);
  const outlet = { id: table.outlet.id, businessId: table.outlet.businessId };

  const { features } = await getEntitlement(prisma, outlet.businessId);
  if (!features.onlinePayment) {
    throw new HttpError(
      403,
      "plan_feature_unavailable",
      { feature: ["onlinePayment"] },
      "Online payment is not available, please pay at the cashier",
    );
  }
  // 503 bila belum dikonfigurasi, dimatikan (PAYMENT_GATEWAY_ORDER=none), atau gateway-nya
  // mewajibkan mitra (Piti) sedangkan business ini belum punya mitra yang live.
  const { gateway, merchantId } = await resolveOrderCheckout(outlet.businessId);

  const now = new Date();
  const prepared = await prisma.$transaction(async (tx) => {
    await repo.lockOrder(tx, orderId);
    const order = ensureFound(await repo.findOrder(tx, outlet.id, orderId));
    if (order.status !== "PENDING_PAYMENT") {
      throw new HttpError(
        409,
        "order_not_payable",
        { status: [order.status] },
        `Order with status ${order.status} cannot be paid`,
      );
    }
    if ((await repo.countPaidPayments(tx, orderId)) > 0) {
      throw new HttpError(
        409,
        "order_already_paid",
        undefined,
        "Order is already paid",
      );
    }

    const reusable = await repo.findReusableCheckout(
      tx,
      orderId,
      new Date(now.getTime() + REUSE_MARGIN_MS),
    );
    if (reusable) return { reused: true as const, payment: reusable };

    const payment = await repo.createPayment(tx, {
      outletId: outlet.id,
      orderId,
      method: "OTHER", // diganti sesuai pilihan pelanggan saat lunas
      status: "PENDING",
      amount: order.total,
      provider: gateway.name,
      gatewayMerchantId: merchantId,
      expiresAt: new Date(now.getTime() + ONLINE_CHECKOUT_MINUTES * 60 * 1000),
    });
    await writeAudit(tx, {
      ...meta,
      action: "payment.online-start",
      entity: "Payment",
      entityId: payment.id,
      businessId: outlet.businessId,
      outletId: outlet.id,
      newValues: { orderId, amount: payment.amount },
    });
    return { reused: false as const, payment, orderNumber: order.orderNumber };
  });

  if (prepared.reused) return { ...toCheckout(prepared.payment), reused: true };

  // Panggil gateway DI LUAR transaction.
  const { payment, orderNumber } = prepared;
  try {
    const checkout = await gateway.createCheckout({
      reference: toGatewayReference("order", payment.id),
      amount: payment.amount,
      itemName: `${table.outlet.name} - ${orderNumber}`,
      startAt: now,
      expiryMinutes: ONLINE_CHECKOUT_MINUTES,
      merchantId,
    });
    const saved = await repo.updatePayment(prisma, payment.id, {
      checkoutToken: checkout.token,
      checkoutUrl: checkout.url,
    });
    return { ...toCheckout(saved), reused: false };
  } catch (err) {
    await repo.updatePayment(prisma, payment.id, { status: "FAILED" });
    throw err;
  }
};

// Status dari Midtrans → Payment & order. Dipanggil webhook & sinkron. Idempoten.
export const applyOrderGatewayResult = async (
  paymentId: string,
  gw: {
    status: GatewayStatus;
    grossAmount: string | null;
    transactionId: string | null;
    method?: PaymentMethod | null;
  },
) => {
  const changed = await prisma.$transaction(async (tx) => {
    const found = await repo.findPaymentById(tx, paymentId);
    if (!found || !found.provider) {
      logger.warn({ paymentId }, "payment: pembayaran online tidak ditemukan");
      return null;
    }
    // Lock order seperti recordPayment: webhook & kasir untuk order yang sama antre.
    await repo.lockOrder(tx, found.orderId);
    const payment = (await repo.findPaymentById(tx, paymentId))!;
    const { orderId, outletId } = payment;

    const audit = (action: string, newValues: unknown, description?: string) =>
      writeAudit(tx, {
        action,
        entity: "Payment",
        entityId: payment.id,
        businessId: payment.outlet.businessId,
        outletId,
        actorType: "SYSTEM",
        oldValues: { status: payment.status },
        newValues,
        ...(description ? { description } : {}),
      });

    if (gw.status === "PAID") {
      if (payment.status === "PAID") return null; // notifikasi duplikat
      if (!gw.grossAmount || !money(gw.grossAmount).equals(payment.amount)) {
        logger.error(
          { paymentId, expected: payment.amount, got: gw.grossAmount },
          "payment: nominal tidak cocok",
        );
        return null;
      }

      const order = ensureFound(await repo.findOrder(tx, outletId, orderId));
      const paidElsewhere = (await repo.countPaidPayments(tx, orderId)) > 0;
      if (paidElsewhere || order.status !== "PENDING_PAYMENT") {
        // Uang masuk, tapi order sudah dibayar di kasir / dibatalkan.
        // Tidak boleh ada 2 payment PAID → tandai & refund manual lewat dashboard gateway.
        // Muncul di antrean super admin (GET /admin/payments/needs-refund).
        logger.error(
          { paymentId, orderStatus: order.status },
          "payment: pembayaran online perlu di-refund manual",
        );
        await repo.updatePayment(tx, payment.id, {
          status: "CANCELLED",
          providerReference: gw.transactionId,
          notes:
            "NEEDS_REFUND: dibayar online setelah order dibayar/dibatalkan",
          refundRequiredAt: new Date(),
        });
        await audit("payment.needs-refund", {
          status: "CANCELLED",
          orderStatus: order.status,
        });
        return null;
      }

      await repo.updatePayment(tx, payment.id, {
        status: "PAID",
        paidAt: new Date(),
        providerReference: gw.transactionId,
        method: gw.method ?? "OTHER",
      });

      // Dana sub-merchant dicairkan gateway langsung ke restoran. Mengkreditkan saldo juga
      // berarti Qrave membayar dua kali. Refund-nya otomatis tidak mendebit (tidak ada kredit).
      if (!payment.gatewayMerchantId) {
        await creditOnlinePayment(tx, {
          id: payment.id,
          outletId,
          amount: payment.amount,
          reference: order.orderNumber,
        });
      }

      await repo.placePendingOrder(tx, orderId);
      await createTicketForOrder(tx, outletId, orderId);
      await audit("payment.online-paid", {
        status: "PAID",
        orderStatus: "PLACED",
      });
      return { outletId, orderId };
    }

    // Gagal / kedaluwarsa: order tetap PENDING_PAYMENT (coba lagi, atau bayar di kasir).
    if (
      payment.status === "PENDING" &&
      (gw.status === "FAILED" || gw.status === "EXPIRED")
    ) {
      await repo.updatePayment(tx, payment.id, {
        status: gw.status,
        providerReference: gw.transactionId,
      });
      await audit("payment.online-closed", { status: gw.status });
      return null;
    }

    // Refund dari dashboard Midtrans: sama seperti refund kasir → order dibatalkan.
    if (payment.status === "PAID" && gw.status === "REFUNDED") {
      await repo.updatePayment(tx, payment.id, { status: "REFUNDED" });
      const balance = await debitRefundedPayment(tx, {
        id: payment.id,
        outletId,
      });
      await repo.cancelOrder(tx, orderId);
      await cancelTicketsForOrder(tx, orderId);
      await audit(
        "payment.online-refunded",
        { status: "REFUNDED", orderStatus: "CANCELLED", balance },
        "Refund via Midtrans dashboard",
      );
      return { outletId, orderId };
    }

    // Refund untuk pembayaran yang memang menunggu refund manual → antrean selesai otomatis.
    if (
      payment.status === "CANCELLED" &&
      gw.status === "REFUNDED" &&
      payment.refundRequiredAt &&
      !payment.refundedAt
    ) {
      await repo.updatePayment(tx, payment.id, {
        refundedAt: new Date(),
        refundReference: "Notifikasi refund dari gateway",
      });
      await audit("payment.needs-refund-resolved", { refundedAt: "gateway" });
      return null;
    }
    return null; // duplikat / status belum berubah
  });

  // Setelah commit: tiket baru / batal tampil di layar dapur.
  if (changed) await publishOrderTickets(changed.outletId, changed.orderId);
};

// Untuk webhook: merchant tempat checkout dibuat (null = akun Qrave / payment tidak ada).
export const getOrderPaymentMerchantId = async (paymentId: string) =>
  (await repo.findPaymentById(prisma, paymentId))?.gatewayMerchantId ?? null;

// Cadangan bila webhook belum/tidak sampai.
const syncOnlinePayment = async (payment: {
  id: string;
  provider: string | null;
  gatewayMerchantId: string | null;
  expiresAt: Date | null;
}) => {
  if (!payment.provider) return;
  try {
    // Gateway tempat transaksi ini dibuat, bukan gateway aktif sekarang.
    const gw = await getGateway(payment.provider).getStatus(
      toGatewayReference("order", payment.id),
      payment.gatewayMerchantId,
    );
    if (gw) return await applyOrderGatewayResult(payment.id, gw);

    // Belum ada transaksi di Midtrans dan halaman Snap sudah habis → EXPIRED.
    if (
      payment.expiresAt &&
      Date.now() > payment.expiresAt.getTime() + EXPIRY_GRACE_MS
    ) {
      await applyOrderGatewayResult(payment.id, {
        status: "EXPIRED",
        grossAmount: null,
        transactionId: null,
      });
    }
  } catch (err) {
    logger.warn(
      { err, paymentId: payment.id },
      "payment: gagal sinkron status gateway",
    );
  }
};

// Dipakai job pembatalan order: pastikan status checkout yang menggantung sebelum membatalkan.
export const syncPendingOnlinePayments = async (orderId: string) => {
  for (const payment of await repo.findPendingOnlinePayments(prisma, orderId)) {
    await syncOnlinePayment(payment);
  }
};

// Dipoll halaman pelanggan setelah popup Snap ditutup.
export const getOnlinePaymentStatus = async (
  qrToken: string,
  orderId: string,
) => {
  const { table } = await findPublicOrder(qrToken, orderId);

  let payment = await repo.findLatestOnlinePayment(prisma, orderId);
  if (payment?.status === "PENDING") {
    await syncOnlinePayment(payment);
    payment = await repo.findLatestOnlinePayment(prisma, orderId);
  }
  const order = ensureFound(
    await repo.findOrder(prisma, table.outlet.id, orderId),
  );
  // Endpoint publik: id merchant tidak perlu diketahui pelanggan.
  const { gatewayMerchantId: _merchant, ...publicPayment } = payment ?? {};
  return {
    order: {
      id: order.id,
      orderNumber: order.orderNumber,
      status: order.status,
      total: order.total,
    },
    payment: payment ? publicPayment : null,
  };
};

// Order dibayar / dibatalkan di kasir: tutup checkout online yang menggantung.
// Panggil `closePendingOnlinePayments` DI DALAM transaction, lalu
// `cancelAtGateway` SETELAH commit (best effort, gagal hanya dicatat di log).
export const closePendingOnlinePayments = (
  tx: Prisma.TransactionClient,
  orderId: string,
) => repo.closePendingOnlinePayments(tx, orderId);

export const cancelAtGateway = async (
  payments: { id: string; provider: string | null }[],
) => {
  for (const { id, provider } of payments) {
    if (!provider) continue;
    try {
      await getGateway(provider).cancel(toGatewayReference("order", id));
    } catch (err) {
      logger.warn(
        { err, paymentId: id },
        "payment: gagal membatalkan transaksi di gateway",
      );
    }
  }
};
