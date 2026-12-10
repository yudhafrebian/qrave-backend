import { HttpError } from "../../lib/errors";
import { Role } from "../../generated/prisma/enums";
import * as repo from "./admin.repository";
import { prisma } from "../../config/prisma";
import { writeAudit, type AuditMeta } from "../../lib/audit";
import { money } from "../../lib/money";
import { FREE_PLAN_CODE } from "../plan/plan.constants";
import {
  activatePendingSubscription,
  addInterval,
  startSubscription,
} from "../plan/plan.service";
import { issueInvoice, sendInvoiceEmail } from "../billing/invoice.service";
import type { ActivateSubscriptionInput } from "./admin.schema";
import { paginated, PaginationQuery } from "../../lib/pagination";
import { disconnectUser } from "../../realtime/socket";

export const listUsers = async (
  params: PaginationQuery & { search?: string | undefined },
) => {
  const { items, total } = await repo.listUsers(params);
  return paginated(items, total, params);
};

// Nonaktif: login, refresh token, dan request berikutnya ditolak; socket realtime diputus.
export const updateUserStatus = async (
  targetId: string,
  input: { active: boolean; reason?: string | undefined },
  meta: AuditMeta,
) => {
  if (meta.userId === targetId) {
    throw new HttpError(
      400,
      "cannot_change_own_status",
      undefined,
      "You cannot change your own status",
    );
  }

  const target = await repo.findUserById(targetId);
  if (!target)
    throw new HttpError(404, "user_not_found", undefined, "User not found");

  if (target.role === Role.SUPER_ADMIN) {
    throw new HttpError(
      403,
      "cannot_change_super_admin",
      undefined,
      "Super admin status cannot be changed",
    );
  }

  if (target.deletedAt) {
    throw new HttpError(409, "user_deleted", undefined, "This account has been deleted");
  }
  if (target.active === input.active) return target;

  const user = await prisma.$transaction(async (tx) => {
    const user = await repo.setUserActive(tx, targetId, input.active);
    await writeAudit(tx, {
      ...meta,
      action: input.active ? "user.activate" : "user.deactivate",
      entity: "User",
      entityId: targetId,
      oldValues: { active: target.active },
      newValues: { active: input.active, ...(input.reason && { reason: input.reason }) },
    });
    return user;
  });
  if (!input.active) disconnectUser(targetId);
  return user;
};

// Aktivasi paket manual oleh super admin, di luar payment gateway.
// PAID: pembayaran dicatat (provider "manual"), periode disambung seperti checkout
//       gateway, invoice terbit + email ke OWNER.
// COMPLIMENTARY: paket diganti tanpa pembayaran, alasan wajib (audit), tanpa invoice.
export const activateSubscription = async (
  businessId: string,
  input: ActivateSubscriptionInput,
  meta: AuditMeta,
) => {
  const business = await prisma.business.findUnique({ where: { id: businessId }, select: { id: true, closedAt: true } });
  if (!business) throw new HttpError(404, "business_not_found", undefined, "Business not found");
  if (business.closedAt) {
    throw new HttpError(409, "business_closed", undefined, "Business has been closed by its owner");
  }

  const price = await prisma.planPrice.findFirst({
    where: { interval: input.interval, active: true, plan: { code: input.planCode, active: true } },
    select: { id: true, planId: true, amount: true, discountAmount: true, currency: true },
  });
  if (!price) {
    throw new HttpError(404, "plan_price_not_found", undefined, "Plan or price not found");
  }

  if (input.mode === "COMPLIMENTARY") {
    return prisma.$transaction(async (tx) => {
      const now = new Date();
      const periodEnd = input.planCode === FREE_PLAN_CODE ? null : addInterval(now, input.interval);
      const subscription = await startSubscription(tx, { businessId, planPriceId: price.id, periodEnd, now });
      await writeAudit(tx, {
        ...meta,
        action: "subscription.activate-manual",
        entity: "Subscription",
        entityId: subscription.id,
        businessId,
        description: input.reason,
        newValues: { mode: input.mode, reason: input.reason, subscription },
      });
      return { ...subscription, payment: null, invoice: null };
    });
  }

  if (input.planCode === FREE_PLAN_CODE || money(price.amount).minus(price.discountAmount).lte(0)) {
    throw new HttpError(
      400,
      "plan_price_not_payable",
      { planCode: ["free_plan"] },
      "Free plan does not need payment",
    );
  }
  const reference = input.reference ?? null;
  if (reference && (await repo.findManualPaymentByReference(reference))) {
    throw new HttpError(
      409,
      "duplicate_payment_reference",
      { reference: ["already_exists"] },
      "A payment with this reference has already been recorded",
    );
  }

  const { subscription, payment, invoice } = await prisma.$transaction(async (tx) => {
    const now = new Date();
    const pending = await tx.subscription.create({
      data: {
        businessId,
        planId: price.planId,
        planPriceId: price.id,
        status: "PENDING",
        amount: price.amount,
        discountAmount: price.discountAmount,
        currency: price.currency,
      },
    });
    const payment = await tx.subscriptionPayment.create({
      data: {
        subscriptionId: pending.id,
        amount: input.amount,
        currency: price.currency,
        status: "PAID",
        provider: "manual",
        providerReference: reference,
        method: input.method,
        paidAt: input.paidAt,
      },
    });
    // Perpanjangan paket + interval yang sama disambung dari akhir periode lama.
    const subscription = (await activatePendingSubscription(tx, pending.id, now))!;
    const invoice = await issueInvoice(tx, payment.id, now);
    await writeAudit(tx, {
      ...meta,
      action: "subscription.activate-manual",
      entity: "Subscription",
      entityId: subscription.id,
      businessId,
      newValues: {
        mode: input.mode,
        paymentId: payment.id,
        amount: payment.amount,
        method: input.method,
        reference,
        paidAt: input.paidAt,
        invoiceNumber: invoice.number,
        currentPeriodEnd: subscription.currentPeriodEnd,
      },
    });
    return { subscription, payment, invoice };
  });

  await sendInvoiceEmail(invoice);
  return {
    ...subscription,
    payment: { id: payment.id, amount: payment.amount, method: payment.method, paidAt: payment.paidAt },
    invoice: { id: invoice.id, number: invoice.number },
  };
};
