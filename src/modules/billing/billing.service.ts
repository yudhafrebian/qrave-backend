import { prisma } from "../../config/prisma";
import { writeAudit, type AuditMeta } from "../../lib/audit";
import { HttpError } from "../../lib/errors";
import { logger } from "../../lib/logger";
import {
  getActiveGateway,
  getGateway,
  toGatewayReference,
  type GatewayStatus,
} from "../../lib/payment-gateway";
import { money } from "../../lib/money";
import { ensureFound } from "../../lib/tenant-guard";
import { activatePendingSubscription } from "../plan/plan.service";
import * as repo from "./billing.repository";
import { issueInvoice, sendInvoiceEmail } from "./invoice.service";

// Checkout & halaman Snap berlaku 15 menit.
export const CHECKOUT_EXPIRY_MINUTES = 15;
// Toleransi jam server vs Midtrans sebelum checkout dianggap kedaluwarsa.
const EXPIRY_GRACE_MS = 2 * 60 * 1000;

// ---------------------------------------------------------------------------
// Checkout: upgrade / perpanjang paket lewat Midtrans Snap
// ---------------------------------------------------------------------------

export const createCheckout = async (
  businessId: string,
  planPriceId: string,
  meta: AuditMeta,
) => {
  const gateway = getActiveGateway("subscription"); // 503 bila belum dikonfigurasi

  const price = await repo.findPayablePrice(planPriceId);
  if (!price)
    throw new HttpError(
      404,
      "plan_price_not_found",
      undefined,
      "Plan price not found",
    );

  const total = money(price.amount).minus(price.discountAmount);
  if (total.lte(0)) {
    throw new HttpError(
      400,
      "plan_price_not_payable",
      { planPriceId: ["free_plan"] },
      "Free plan does not need payment",
    );
  }

  const now = new Date();
  const expiresAt = new Date(
    now.getTime() + CHECKOUT_EXPIRY_MINUTES * 60 * 1000,
  );

  // Subscription PENDING tidak memengaruhi paket aktif sampai dibayar.
  const payment = await prisma.$transaction(async (tx) => {
    const subscription = await repo.createSubscription(tx, {
      businessId,
      planId: price.planId,
      planPriceId: price.id,
      status: "PENDING",
      amount: price.amount,
      discountAmount: price.discountAmount,
      currency: price.currency,
    });
    const payment = await repo.createPayment(tx, {
      subscriptionId: subscription.id,
      amount: total,
      currency: price.currency,
      status: "PENDING",
      provider: gateway.name,
      expiresAt,
    });
    await writeAudit(tx, {
      ...meta,
      action: "subscription.checkout",
      entity: "SubscriptionPayment",
      entityId: payment.id,
      businessId,
      newValues: {
        planCode: price.plan.code,
        interval: price.interval,
        amount: total,
      },
    });
    return payment;
  });

  // Panggil Midtrans DI LUAR transaction: request jaringan tidak boleh menahan koneksi DB.
  try {
    const checkout = await gateway.createCheckout({
      reference: toGatewayReference("subscription", payment.id),
      amount: total,
      itemName: `Qrave ${price.plan.name} (${price.interval === "MONTHLY" ? "Bulanan" : "Tahunan"})`,
      startAt: now,
      expiryMinutes: CHECKOUT_EXPIRY_MINUTES,
    });
    return {
      paymentId: payment.id,
      subscriptionId: payment.subscriptionId,
      amount: total,
      currency: payment.currency,
      expiresAt,
      snapToken: checkout.token,
      redirectUrl: checkout.url,
    };
  } catch (err) {
    await repo.failCheckout(payment.id, payment.subscriptionId);
    throw err;
  }
};

// ---------------------------------------------------------------------------
// Menerapkan status dari Midtrans (dipanggil webhook & sinkron). Idempoten.
// ---------------------------------------------------------------------------

export type GatewayResult = {
  status: GatewayStatus;
  grossAmount: string | null;
  transactionId: string | null;
};

export const applyGatewayResult = async (paymentId: string, gw: GatewayResult) => {
  const invoice = await applyInTransaction(paymentId, gw);
  // Email setelah commit; gagal kirim tidak membatalkan pembayaran.
  if (invoice) await sendInvoiceEmail(invoice);
};

// Mengembalikan invoice bila pembayaran baru saja lunas.
const applyInTransaction = (paymentId: string, gw: GatewayResult) =>
  prisma.$transaction(async (tx) => {
    await repo.lockPayment(tx, paymentId);
    const payment = await repo.findPaymentById(tx, paymentId);
    if (!payment) {
      logger.warn({ paymentId }, "billing: pembayaran tidak ditemukan");
      return;
    }

    const now = new Date();
    const audit = (action: string, newValues: unknown, description?: string) =>
      writeAudit(tx, {
        action,
        entity: "SubscriptionPayment",
        entityId: payment.id,
        businessId: payment.subscription.businessId,
        actorType: "SYSTEM",
        oldValues: { status: payment.status },
        newValues,
        ...(description ? { description } : {}),
      });

    // PENDING → PAID: aktifkan paket.
    if (payment.status === "PENDING" && gw.status === "PAID") {
      if (!gw.grossAmount || !money(gw.grossAmount).equals(payment.amount)) {
        // Jangan aktifkan; perlu dicek manual.
        logger.error(
          { paymentId, expected: payment.amount, got: gw.grossAmount },
          "billing: nominal tidak cocok",
        );
        return;
      }
      await repo.updatePayment(tx, payment.id, {
        status: "PAID",
        paidAt: now,
        providerReference: gw.transactionId,
      });
      const subscription = await activatePendingSubscription(
        tx,
        payment.subscription.id,
        now,
      );
      if (!subscription)
        logger.error(
          { paymentId },
          "billing: dibayar tapi subscription bukan PENDING",
        );
      // Uang sudah diterima → invoice tetap terbit walau aktivasi perlu dicek manual.
      const invoice = await issueInvoice(tx, payment.id, now);
      await audit("subscription-payment.paid", {
        status: "PAID",
        subscriptionId: payment.subscription.id,
        currentPeriodEnd: subscription?.currentPeriodEnd ?? null,
        invoiceNumber: invoice.number,
      });
      return invoice;
    }

    // PENDING → gagal / kedaluwarsa: tutup checkout.
    if (
      payment.status === "PENDING" &&
      (gw.status === "FAILED" || gw.status === "EXPIRED")
    ) {
      await repo.updatePayment(tx, payment.id, {
        status: gw.status,
        providerReference: gw.transactionId,
      });
      await repo.cancelPendingSubscription(tx, payment.subscription.id, now);
      await audit("subscription-payment.closed", { status: gw.status });
      return;
    }

    // Refund dari dashboard Midtrans: dicatat saja, paket TIDAK otomatis diturunkan.
    if (payment.status === "PAID" && gw.status === "REFUNDED") {
      await repo.updatePayment(tx, payment.id, { status: "REFUNDED" });
      await audit(
        "subscription-payment.refunded",
        { status: "REFUNDED" },
        "Refund via Midtrans dashboard",
      );
      logger.warn(
        { paymentId },
        "billing: pembayaran langganan di-refund, cek paket business secara manual",
      );
      return;
    }

    // Uang masuk untuk checkout yang sudah ditutup → harus ditangani manual.
    if (gw.status === "PAID" && payment.status !== "PAID") {
      logger.error(
        { paymentId, status: payment.status },
        "billing: pembayaran masuk untuk checkout yang sudah ditutup",
      );
    }
    // Selain itu: notifikasi duplikat / status belum berubah → abaikan.
  });

// ---------------------------------------------------------------------------
// Status pembayaran (dipoll frontend setelah popup Snap ditutup)
// ---------------------------------------------------------------------------

// Cadangan bila webhook belum/tidak sampai (mis. development di localhost).
const syncFromGateway = async (payment: {
  id: string;
  provider: string | null;
  expiresAt: Date | null;
}) => {
  if (!payment.provider) return;
  try {
    // Gateway tempat transaksi ini dibuat, bukan gateway aktif sekarang.
    const gw = await getGateway(payment.provider).getStatus(
      toGatewayReference("subscription", payment.id),
    );
    if (gw) return await applyGatewayResult(payment.id, gw);

    // Belum ada transaksi di Midtrans dan halaman Snap sudah habis → EXPIRED.
    if (
      payment.expiresAt &&
      Date.now() > payment.expiresAt.getTime() + EXPIRY_GRACE_MS
    ) {
      await applyGatewayResult(payment.id, {
        status: "EXPIRED",
        grossAmount: null,
        transactionId: null,
      });
    }
  } catch (err) {
    // Gagal sinkron tidak menggagalkan request; status lokal tetap dikembalikan.
    logger.warn(
      { err, paymentId: payment.id },
      "billing: gagal sinkron status gateway",
    );
  }
};

export const getPayment = async (businessId: string, paymentId: string) => {
  const payment = ensureFound(
    await repo.findPaymentForBusiness(businessId, paymentId),
  );
  if (payment.status !== "PENDING") return payment;

  await syncFromGateway(payment);
  return ensureFound(await repo.findPaymentForBusiness(businessId, paymentId));
};
