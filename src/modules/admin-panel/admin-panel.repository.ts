import { prisma } from "../../config/prisma";
import { Prisma } from "../../generated/prisma/client";
import { toSkipTake } from "../../lib/pagination";
import type {
  ListAuditLogsQuery,
  ListBusinessesQuery,
  NeedsRefundQuery,
} from "./admin-panel.schema";

type Tx = Prisma.TransactionClient;
type Num = Prisma.Decimal | string | number;

const LIVE_STATUSES = ["ACTIVE", "PAST_DUE"] as const;

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

export const countBusinesses = async (since: Date) => {
  const [total, active, newSince] = await prisma.$transaction([
    prisma.business.count(),
    prisma.business.count({ where: { active: true } }),
    prisma.business.count({ where: { createdAt: { gte: since } } }),
  ]);
  return { total, active, newSince };
};

// Semua paket muncul (urut pembuatan: FREE, BASIC, PRO), termasuk yang belum dipakai.
export const countLiveSubscriptionsByPlan = () =>
  prisma.$queryRaw<{ plan: string; name: string; active: number; pastDue: number }[]>`
    SELECT pl."code" AS "plan",
           pl."name" AS "name",
           COUNT(s."id") FILTER (WHERE s."status" = 'ACTIVE'::"SubscriptionStatus")::int AS "active",
           COUNT(s."id") FILTER (WHERE s."status" = 'PAST_DUE'::"SubscriptionStatus")::int AS "pastDue"
    FROM "Plan" pl
    LEFT JOIN "Subscription" s
      ON s."planId" = pl."id"
     AND s."status" IN ('ACTIVE'::"SubscriptionStatus", 'PAST_DUE'::"SubscriptionStatus")
    GROUP BY pl."id"
    ORDER BY pl."createdAt"`;

export const countExpiredSubscriptions = (since: Date) =>
  prisma.subscription.count({
    where: { status: "EXPIRED", updatedAt: { gte: since } },
  });

// Total per bulan kalender (YYYY-MM) menurut `timezone`, mulai bulan `firstMonth` (YYYY-MM-01).
// Bulan tanpa transaksi tidak muncul; diisi 0 di service.
export const subscriptionRevenueByMonth = (firstMonth: string, timezone: string) =>
  prisma.$queryRaw<{ month: string; amount: Num }[]>`
    SELECT to_char((sp."paidAt" AT TIME ZONE 'UTC') AT TIME ZONE ${timezone}, 'YYYY-MM') AS "month",
           SUM(sp."amount") AS "amount"
    FROM "SubscriptionPayment" sp
    WHERE sp."status" = 'PAID'::"SubscriptionPaymentStatus"
      AND sp."paidAt" >= ((${firstMonth}::date)::timestamp AT TIME ZONE ${timezone}) AT TIME ZONE 'UTC'
    GROUP BY 1`;

// Transaksi pelanggan yang lunas lewat payment gateway (provider terisi).
export const onlineSalesByMonth = (firstMonth: string, timezone: string) =>
  prisma.$queryRaw<{ month: string; amount: Num; count: number }[]>`
    SELECT to_char((p."paidAt" AT TIME ZONE 'UTC') AT TIME ZONE ${timezone}, 'YYYY-MM') AS "month",
           SUM(p."amount") AS "amount",
           COUNT(*)::int AS "count"
    FROM "Payment" p
    WHERE p."status" = 'PAID'::"PaymentStatus"
      AND p."provider" IS NOT NULL
      AND p."paidAt" >= ((${firstMonth}::date)::timestamp AT TIME ZONE ${timezone}) AT TIME ZONE 'UTC'
    GROUP BY 1`;

export const countPendingWork = async () => {
  const [needsRefund, bankAccountsToVerify, withdrawalsToProcess] =
    await prisma.$transaction([
      prisma.payment.count({ where: { refundRequiredAt: { not: null }, refundedAt: null } }),
      prisma.bankAccount.count({ where: { status: "PENDING_VERIFICATION" } }),
      prisma.withdrawal.count({ where: { status: { in: ["PENDING", "PROCESSING"] } } }),
    ]);
  return { needsRefund, bankAccountsToVerify, withdrawalsToProcess };
};

// ---------------------------------------------------------------------------
// Daftar & detail business
// ---------------------------------------------------------------------------

const liveSubscriptionSelect = {
  where: { status: { in: [...LIVE_STATUSES] } },
  take: 1,
  select: {
    status: true,
    currentPeriodEnd: true,
    plan: { select: { code: true, name: true } },
  },
} satisfies Prisma.Business$subscriptionsArgs;

export const listBusinesses = async (q: ListBusinessesQuery) => {
  const where: Prisma.BusinessWhereInput = {
    ...(q.search && {
      OR: [
        { name: { contains: q.search, mode: "insensitive" } },
        { slug: { contains: q.search, mode: "insensitive" } },
        {
          members: {
            some: {
              role: "OWNER",
              user: { email: { contains: q.search, mode: "insensitive" } },
            },
          },
        },
      ],
    }),
    ...(q.active !== undefined && { active: q.active }),
    ...((q.plan || q.subscriptionStatus) && {
      subscriptions: {
        some: {
          status: q.subscriptionStatus ?? { in: [...LIVE_STATUSES] },
          ...(q.plan && { plan: { code: q.plan } }),
        },
      },
    }),
  };

  const [items, total] = await prisma.$transaction([
    prisma.business.findMany({
      where,
      orderBy: { createdAt: "desc" },
      ...toSkipTake(q),
      select: {
        id: true,
        name: true,
        slug: true,
        active: true,
        suspendedAt: true,
        closedAt: true,
        createdAt: true,
        members: {
          where: { role: "OWNER" },
          select: { user: { select: { id: true, name: true, email: true } } },
        },
        _count: { select: { outlets: true } },
        subscriptions: liveSubscriptionSelect,
      },
    }),
    prisma.business.count({ where }),
  ]);
  return { items, total };
};

export const businessStatusSelect = {
  id: true,
  name: true,
  active: true,
  suspendedAt: true,
  suspendReason: true,
  closedAt: true,
} satisfies Prisma.BusinessSelect;

// Kunci baris business: suspend/unsuspend paralel untuk business yang sama antre.
export const lockBusinessStatus = async (tx: Tx, id: string) => {
  await tx.$queryRaw`SELECT "id" FROM "Business" WHERE "id" = ${id}::uuid FOR UPDATE`;
  return tx.business.findUnique({ where: { id }, select: businessStatusSelect });
};

export const setBusinessSuspension = (
  tx: Tx,
  id: string,
  data: { active: boolean; suspendedAt: Date | null; suspendReason: string | null },
) => tx.business.update({ where: { id }, data, select: businessStatusSelect });

export const findOutletIds = async (tx: Tx, businessId: string) =>
  (await tx.outlet.findMany({ where: { businessId }, select: { id: true } })).map((o) => o.id);

export const findBusinessDetail = (id: string) =>
  prisma.business.findUnique({
    where: { id },
    select: {
      id: true,
      name: true,
      slug: true,
      legalName: true,
      phone: true,
      email: true,
      address: true,
      active: true,
      suspendedAt: true,
      suspendReason: true,
      closedAt: true,
      createdAt: true,
      members: {
        orderBy: { createdAt: "asc" },
        select: {
          role: true,
          user: { select: { id: true, name: true, email: true, active: true } },
        },
      },
      outlets: {
        orderBy: { createdAt: "asc" },
        select: { id: true, name: true, code: true, timezone: true, active: true, createdAt: true },
      },
      subscriptions: {
        orderBy: { createdAt: "desc" },
        take: 20,
        select: {
          id: true,
          status: true,
          plan: { select: { code: true, name: true } },
          planPrice: { select: { interval: true } },
          amount: true,
          discountAmount: true,
          currentPeriodStart: true,
          currentPeriodEnd: true,
          cancelledAt: true,
          createdAt: true,
          payments: {
            orderBy: { createdAt: "desc" },
            take: 5,
            select: {
              id: true,
              status: true,
              amount: true,
              provider: true,
              paidAt: true,
              createdAt: true,
            },
          },
        },
      },
    },
  });

// ---------------------------------------------------------------------------
// Antrean "perlu refund"
// ---------------------------------------------------------------------------

const needsRefundSelect = {
  id: true,
  amount: true,
  method: true,
  provider: true,
  providerReference: true,
  gatewayMerchantId: true, // refund dilakukan di merchant ini (dashboard Piti)
  notes: true,
  refundRequiredAt: true,
  refundedAt: true,
  refundReference: true,
  order: { select: { id: true, orderNumber: true, status: true, total: true } },
  outlet: {
    select: { id: true, name: true, business: { select: { id: true, name: true } } },
  },
} satisfies Prisma.PaymentSelect;

export const listNeedsRefund = async (q: NeedsRefundQuery) => {
  const open = q.status === "open";
  const where: Prisma.PaymentWhereInput = {
    refundRequiredAt: { not: null },
    refundedAt: open ? null : { not: null },
  };
  const [items, total] = await prisma.$transaction([
    prisma.payment.findMany({
      where,
      // Yang belum: terlama dulu (paling mendesak). Yang sudah: terbaru dulu.
      orderBy: open ? { refundRequiredAt: "asc" } : { refundedAt: "desc" },
      ...toSkipTake(q),
      select: needsRefundSelect,
    }),
    prisma.payment.count({ where }),
  ]);
  return { items, total };
};

export const findRefundCase = (tx: Tx, id: string) =>
  tx.payment.findUnique({
    where: { id },
    select: {
      id: true,
      outletId: true,
      refundRequiredAt: true,
      refundedAt: true,
      outlet: { select: { businessId: true } },
    },
  });

// Guard refundedAt null: dua admin menandai bersamaan → hanya satu yang berhasil.
export const markRefunded = (tx: Tx, id: string, reference: string, at: Date) =>
  tx.payment.updateMany({
    where: { id, refundRequiredAt: { not: null }, refundedAt: null },
    data: { refundedAt: at, refundReference: reference },
  });

export const findNeedsRefundById = (id: string) =>
  prisma.payment.findUniqueOrThrow({ where: { id }, select: needsRefundSelect });

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------

export const listAuditLogs = async (q: ListAuditLogsQuery) => {
  const where: Prisma.AuditLogWhereInput = {
    ...(q.businessId && { businessId: q.businessId }),
    ...(q.outletId && { outletId: q.outletId }),
    ...(q.userId && { userId: q.userId }),
    ...(q.entity && { entity: q.entity }),
    ...(q.entityId && { entityId: q.entityId }),
    ...(q.action && { action: { startsWith: q.action } }),
    ...(q.actorType && { actorType: q.actorType }),
    ...((q.from || q.to) && {
      createdAt: { ...(q.from && { gte: q.from }), ...(q.to && { lte: q.to }) },
    }),
  };
  const [items, total] = await prisma.$transaction([
    prisma.auditLog.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      ...toSkipTake(q),
      include: {
        user: { select: { id: true, name: true, email: true } },
        business: { select: { id: true, name: true } },
        outlet: { select: { id: true, name: true } },
      },
    }),
    prisma.auditLog.count({ where }),
  ]);
  return { items, total };
};
