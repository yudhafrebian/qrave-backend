import { prisma } from "../../config/prisma";
import type { Prisma } from "../../generated/prisma/client";
import type { BillingInterval } from "../../generated/prisma/enums";
import { HttpError } from "../../lib/errors";
import { logger } from "../../lib/logger";
import {
  FEATURES,
  GRACE_PERIOD_DAYS,
  type FeatureFlags,
} from "./plan.constants";
import * as repo from "./plan.repository";

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

export const GRACE_PERIOD_MS = GRACE_PERIOD_DAYS * 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Katalog paket (publik)
// ---------------------------------------------------------------------------

// Json dari DB → flag lengkap; key yang tidak dikenal diabaikan, yang hilang = false.
export const parseFeatures = (value: unknown): FeatureFlags => {
  const obj =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  return Object.fromEntries(
    FEATURES.map((f) => [f, obj[f] === true]),
  ) as FeatureFlags;
};

export const listPlans = async () => {
  const plans = await repo.findActivePlans();
  return plans.map((p) => ({ ...p, features: parseFeatures(p.features) }));
};

// ---------------------------------------------------------------------------
// Entitlement: paket aktif + batasan + fitur sebuah business
// ---------------------------------------------------------------------------

export const getEntitlement = async (db: Db, businessId: string) => {
  const subscription = await repo.findActiveSubscription(db, businessId);

  // Dihitung dari tanggal, tidak menunggu job: hasilnya benar walau job belum jalan.
  const end = subscription?.currentPeriodEnd?.getTime();
  const now = Date.now();
  // Lewat masa tenggang → FREE.
  const expired = end !== undefined && end + GRACE_PERIOD_MS <= now;
  // Periode habis tapi masih masa tenggang → fitur paket tetap jalan.
  const pastDue = end !== undefined && !expired && end <= now;

  let plan = expired ? null : (subscription?.plan ?? null);
  if (!plan) {
    if (!expired) {
      // Seharusnya tidak terjadi (business selalu punya subscription aktif).
      logger.warn(
        { businessId },
        "Business tanpa subscription aktif, fallback ke FREE",
      );
    }
    plan = await repo.findFreePlan(db);
    if (!plan) throw new Error("Plan FREE belum di-seed");
  }

  return {
    subscriptionId: subscription?.id ?? null,
    status: expired
      ? ("EXPIRED" as const)
      : pastDue
        ? ("PAST_DUE" as const)
        : (subscription?.status ?? null),
    currentPeriodEnd: subscription?.currentPeriodEnd ?? null,
    // Batas masa tenggang (hanya saat PAST_DUE), untuk banner "segera perpanjang".
    graceEndsAt: pastDue ? new Date(end + GRACE_PERIOD_MS) : null,
    plan: { code: plan.code, name: plan.name },
    limits: { maxOutlets: plan.maxOutlets, maxUsers: plan.maxUsers },
    features: parseFeatures(plan.features),
  };
};

export type Entitlement = Awaited<ReturnType<typeof getEntitlement>>;

const planLimitError = (limit: "outlets" | "users", max: number) =>
  new HttpError(
    403,
    "plan_limit_reached",
    { [limit]: [`max_${max}`] },
    `Your plan allows at most ${max} ${limit}`,
  );

// Wajib dipanggil di dalam transaction yang sama dengan pembuatan outlet.
// lockBusiness membuat request paralel untuk business yang sama antre,
// jadi cek kuota tidak bisa kebobolan.
export const assertCanAddOutlet = async (tx: Tx, businessId: string) => {
  await repo.lockBusiness(tx, businessId);
  const { limits } = await getEntitlement(tx, businessId);
  if (limits.maxOutlets === null) return;

  const count = await repo.countActiveOutlets(tx, businessId);
  if (count >= limits.maxOutlets)
    throw planLimitError("outlets", limits.maxOutlets);
};

// User unik di business = anggota business + anggota semua outlet-nya.
// User yang sudah terhitung (mis. sudah anggota outlet lain) tidak menambah kuota.
export const assertCanAddUser = async (
  tx: Tx,
  businessId: string,
  userId: string,
) => {
  await repo.lockBusiness(tx, businessId);
  const { limits } = await getEntitlement(tx, businessId);
  if (limits.maxUsers === null) return;

  const userIds = new Set(await repo.findBusinessUserIds(tx, businessId));
  if (userIds.has(userId)) return;
  if (userIds.size >= limits.maxUsers)
    throw planLimitError("users", limits.maxUsers);
};

// ---------------------------------------------------------------------------
// Subscription
// ---------------------------------------------------------------------------

// Tanggal yang tidak ada di bulan tujuan dibulatkan ke akhir bulan, bukan meluber
// ke bulan berikutnya: 31 Jan + 1 bulan = 28/29 Feb (bukan 3 Mar), 29 Feb + 1 tahun = 28 Feb.
// Dihitung dalam UTC supaya hasilnya tidak bergantung pada zona waktu server.
export const addInterval = (from: Date, interval: BillingInterval): Date => {
  const months = interval === "MONTHLY" ? 1 : 12;
  const d = new Date(from);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0),
  ).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d;
};

// Satu-satunya jalan untuk mengganti subscription aktif.
// Urutan penting: yang lama di-CANCELLED DULU, baru yang baru dibuat ACTIVE,
// karena partial unique index hanya mengizinkan 1 ACTIVE/PAST_DUE per business.
export const startSubscription = async (
  tx: Tx,
  input: {
    businessId: string;
    planPriceId: string;
    periodEnd: Date | null;
    now?: Date;
  },
) => {
  const now = input.now ?? new Date();
  const price = await repo.findPriceById(tx, input.planPriceId);
  if (!price)
    throw new HttpError(
      404,
      "plan_price_not_found",
      undefined,
      "Plan price not found",
    );

  await repo.lockBusiness(tx, input.businessId);
  await repo.cancelActiveSubscriptions(tx, input.businessId, now);

  return repo.createSubscription(tx, {
    businessId: input.businessId,
    planId: price.planId,
    planPriceId: price.id,
    status: "ACTIVE",
    // Snapshot harga saat ini.
    amount: price.amount,
    discountAmount: price.discountAmount,
    currency: price.currency,
    startsAt: now,
    currentPeriodStart: now,
    currentPeriodEnd: input.periodEnd,
  });
};

// FREE tidak pernah habis: currentPeriodEnd = null.
export const startFreeSubscription = async (tx: Tx, businessId: string) => {
  const price = await repo.findFreeMonthlyPrice(tx);
  if (!price) throw new Error("Plan FREE belum di-seed");
  return startSubscription(tx, {
    businessId,
    planPriceId: price.id,
    periodEnd: null,
  });
};

// Subscription PENDING yang sudah dibayar (via gateway) → ACTIVE, menggantikan yang lama.
// Perpanjangan paket + interval yang sama: periode baru disambung dari akhir periode lama,
// termasuk bila dibayar saat masa tenggang (hari tenggang tidak menjadi bonus).
export const activatePendingSubscription = async (
  tx: Tx,
  subscriptionId: string,
  now = new Date(),
) => {
  const sub = await repo.findSubscriptionForActivation(tx, subscriptionId);
  if (!sub || sub.status !== "PENDING") return null;

  await repo.lockBusiness(tx, sub.businessId);
  const current = await repo.findActiveSubscription(tx, sub.businessId);
  const isRenewal =
    current?.planPriceId === sub.planPriceId &&
    !!current.currentPeriodEnd &&
    current.currentPeriodEnd.getTime() + GRACE_PERIOD_MS > now.getTime();
  const periodStart = isRenewal ? current!.currentPeriodEnd! : now;

  // Sama seperti startSubscription: yang lama di-CANCELLED dulu (partial unique index).
  await repo.cancelActiveSubscriptions(tx, sub.businessId, now);
  return repo.updateSubscription(tx, sub.id, {
    status: "ACTIVE",
    startsAt: now,
    currentPeriodStart: periodStart,
    currentPeriodEnd: addInterval(periodStart, sub.planPrice.interval),
  });
};
