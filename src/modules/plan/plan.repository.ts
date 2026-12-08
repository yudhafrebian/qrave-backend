import { prisma } from "../../config/prisma";
import type { Prisma } from "../../generated/prisma/client";
import { FREE_PLAN_CODE } from "./plan.constants";

// Semua query Prisma modul plan ada di sini.
// Parameter `db` diisi `tx` bila dipanggil di dalam transaction.
type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

// ---------------------------------------------------------------------------
// Plan & harga
// ---------------------------------------------------------------------------

export const findActivePlans = () =>
  prisma.plan.findMany({
    where: { active: true },
    orderBy: { createdAt: "asc" },
    select: {
      code: true,
      name: true,
      description: true,
      maxOutlets: true,
      maxUsers: true,
      features: true,
      prices: {
        where: { active: true },
        orderBy: { interval: "asc" },
        select: {
          id: true,
          interval: true,
          amount: true,
          discountAmount: true,
          currency: true,
        },
      },
    },
  });

export const planLimitSelect = {
  code: true,
  name: true,
  maxOutlets: true,
  maxUsers: true,
  features: true,
} satisfies Prisma.PlanSelect;

export const findFreePlan = (db: Db) =>
  db.plan.findUnique({
    where: { code: FREE_PLAN_CODE },
    select: planLimitSelect,
  });

export const findPriceById = (db: Db, planPriceId: string) =>
  db.planPrice.findUnique({
    where: { id: planPriceId },
    select: {
      id: true,
      planId: true,
      amount: true,
      discountAmount: true,
      currency: true,
    },
  });

export const findFreeMonthlyPrice = (db: Db) =>
  db.planPrice.findFirst({
    where: { plan: { code: FREE_PLAN_CODE }, interval: "MONTHLY" },
    select: { id: true },
  });

// ---------------------------------------------------------------------------
// Subscription
// ---------------------------------------------------------------------------

export const findActiveSubscription = (db: Db, businessId: string) =>
  db.subscription.findFirst({
    where: { businessId, status: { in: ["ACTIVE", "PAST_DUE"] } },
    select: {
      id: true,
      status: true,
      planPriceId: true,
      currentPeriodEnd: true,
      plan: { select: planLimitSelect },
    },
  });

export const cancelActiveSubscriptions = (
  tx: Tx,
  businessId: string,
  at: Date,
) =>
  tx.subscription.updateMany({
    where: { businessId, status: { in: ["ACTIVE", "PAST_DUE"] } },
    data: { status: "CANCELLED", cancelledAt: at },
  });

  export const findSubscriptionForActivation = (
    db: Db,
    subscriptionId: string,
  ) =>
    db.subscription.findUnique({
      where: { id: subscriptionId },
      select: {
        id: true,
        businessId: true,
        status: true,
        planPriceId: true,
        planPrice: { select: { interval: true } },
      },
    });

  export const updateSubscription = (
    tx: Tx,
    subscriptionId: string,
    data: Prisma.SubscriptionUncheckedUpdateInput,
  ) => tx.subscription.update({ where: { id: subscriptionId }, data });

export const createSubscription = (
  tx: Tx,
  data: Prisma.SubscriptionUncheckedCreateInput,
) => tx.subscription.create({ data });

// ---------------------------------------------------------------------------
// Data business untuk cek kuota
// ---------------------------------------------------------------------------

// Kunci row Business sampai transaction selesai.
export const lockBusiness = (tx: Tx, businessId: string) =>
  tx.$queryRaw`SELECT "id" FROM "Business" WHERE "id" = ${businessId}::uuid FOR UPDATE`;

export const countActiveOutlets = (db: Db, businessId: string) =>
  db.outlet.count({ where: { businessId, active: true } });

export const findBusinessUserIds = async (db: Db, businessId: string) => {
  const [businessMembers, outletMembers] = await Promise.all([
    db.businessMember.findMany({
      where: { businessId },
      select: { userId: true },
    }),
    db.outletMember.findMany({
      where: { outlet: { businessId } },
      select: { userId: true },
    }),
  ]);
  return [...businessMembers, ...outletMembers].map((m) => m.userId);
};

// ---------------------------------------------------------------------------
// Job siklus langganan (pengingat, masa tenggang, turun ke FREE)
// ---------------------------------------------------------------------------

const JOB_BATCH = 200;

const lifecycleSelect = {
  id: true,
  businessId: true,
  currentPeriodEnd: true,
  lastReminderDays: true,
  plan: { select: { name: true } },
  business: { select: { name: true } },
} satisfies Prisma.SubscriptionSelect;

export type LifecycleSubscription = Prisma.SubscriptionGetPayload<{
  select: typeof lifecycleSelect;
}>;

const findForJob = (where: Prisma.SubscriptionWhereInput) =>
  prisma.subscription.findMany({
    where,
    select: lifecycleSelect,
    orderBy: { currentPeriodEnd: "asc" },
    take: JOB_BATCH,
  });

// Masa tenggang sudah lewat (cutoff = sekarang - masa tenggang).
export const findGraceEndedSubscriptions = (cutoff: Date) =>
  findForJob({
    status: { in: ["ACTIVE", "PAST_DUE"] },
    currentPeriodEnd: { lte: cutoff },
  });

// Periode berakhir, belum ditandai PAST_DUE.
export const findEndedActiveSubscriptions = (now: Date) =>
  findForJob({ status: "ACTIVE", currentPeriodEnd: { lte: now } });

// Periode berakhir dalam rentang (now, until].
// Business yang disuspend tidak diingatkan (tidak bisa memperpanjang); setelah
// diaktifkan kembali, pengingat terdekat yang jatuh tempo dikirim.
export const findSubscriptionsEndingBy = (now: Date, until: Date) =>
  findForJob({
    status: "ACTIVE",
    currentPeriodEnd: { gt: now, lte: until },
    business: { active: true },
  });

// Guard di `where`: hanya berubah bila kondisinya masih sama
// (job paralel, atau business baru saja memperpanjang). count 0 = lewati.
export const expireSubscription = (tx: Tx, id: string, cutoff: Date) =>
  tx.subscription.updateMany({
    where: {
      id,
      status: { in: ["ACTIVE", "PAST_DUE"] },
      currentPeriodEnd: { lte: cutoff },
    },
    data: { status: "EXPIRED" },
  });

export const markPastDue = (tx: Tx, id: string, now: Date) =>
  tx.subscription.updateMany({
    where: { id, status: "ACTIVE", currentPeriodEnd: { lte: now } },
    data: { status: "PAST_DUE" },
  });

// Hanya pengingat yang lebih dekat dari yang terakhir dikirim (7 → 3 → 1).
export const markReminderSent = (id: string, days: number) =>
  prisma.subscription.updateMany({
    where: {
      id,
      status: "ACTIVE",
      OR: [{ lastReminderDays: null }, { lastReminderDays: { gt: days } }],
    },
    data: { lastReminderDays: days },
  });