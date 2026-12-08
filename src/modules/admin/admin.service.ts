import { HttpError } from "../../lib/errors";
import { Role } from "../../generated/prisma/enums";
import * as repo from "./admin.repository";
import { prisma } from "../../config/prisma";
import type { BillingInterval } from "../../generated/prisma/enums";
import { writeAudit, type AuditMeta } from "../../lib/audit";
import { FREE_PLAN_CODE } from "../plan/plan.constants";
import { addInterval, startSubscription } from "../plan/plan.service";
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

// Aktivasi paket manual oleh super admin (mis. setelah transfer bank),
// sebelum billing otomatis (P9b) tersedia.
export const activateSubscription = async (
  businessId: string,
  input: { planCode: string; interval: BillingInterval },
  meta: AuditMeta,
) => {
  const business = await prisma.business.findUnique({ where: { id: businessId }, select: { id: true, closedAt: true } });
  if (!business) throw new HttpError(404, "business_not_found", undefined, "Business not found");
  if (business.closedAt) {
    throw new HttpError(409, "business_closed", undefined, "Business has been closed by its owner");
  }

  const price = await prisma.planPrice.findFirst({
    where: { interval: input.interval, active: true, plan: { code: input.planCode, active: true } },
    select: { id: true },
  });
  if (!price) {
    throw new HttpError(404, "plan_price_not_found", undefined, "Plan or price not found");
  }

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
      newValues: subscription,
    });
    return subscription;
  });
};
