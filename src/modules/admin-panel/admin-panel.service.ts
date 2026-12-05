import { prisma } from "../../config/prisma";
import { writeAudit, type AuditMeta } from "../../lib/audit";
import { businessDate } from "../../lib/counter";
import { HttpError } from "../../lib/errors";
import { money, type MoneyInput } from "../../lib/money";
import { paginated } from "../../lib/pagination";
import { getEntitlement } from "../plan/plan.service";
import * as repo from "./admin-panel.repository";
import type {
  ListAuditLogsQuery,
  ListBusinessesQuery,
  NeedsRefundQuery,
} from "./admin-panel.schema";

const DAY_MS = 24 * 60 * 60 * 1000;
// Angka bulanan dashboard dihitung menurut kalender WIB.
export const DASHBOARD_TIMEZONE = "Asia/Jakarta";
export const DASHBOARD_MONTHS = 12;
const RECENT_DAYS = 30;

const rp = (value: MoneyInput) => money(value).toString();

// "2026-12" → 12 bulan terakhir sampai bulan ini, terlama dulu.
const lastMonths = (count: number, timezone: string) => {
  const [y, m] = businessDate(timezone).split("-").map(Number) as [number, number];
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - (count - 1 - i), 1));
    return d.toISOString().slice(0, 7);
  });
};

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

export const getDashboard = async () => {
  const since = new Date(Date.now() - RECENT_DAYS * DAY_MS);
  const months = lastMonths(DASHBOARD_MONTHS, DASHBOARD_TIMEZONE);
  const firstMonth = `${months[0]}-01`;

  const [businesses, plans, expired, subscriptionRevenue, onlineSales, pending] =
    await Promise.all([
      repo.countBusinesses(since),
      repo.countLiveSubscriptionsByPlan(),
      repo.countExpiredSubscriptions(since),
      repo.subscriptionRevenueByMonth(firstMonth, DASHBOARD_TIMEZONE),
      repo.onlineSalesByMonth(firstMonth, DASHBOARD_TIMEZONE),
      repo.countPendingWork(),
    ]);

  const revenue = new Map(subscriptionRevenue.map((r) => [r.month, r.amount]));
  const online = new Map(onlineSales.map((r) => [r.month, r]));

  return {
    timezone: DASHBOARD_TIMEZONE,
    businesses: {
      total: businesses.total,
      active: businesses.active,
      newLast30Days: businesses.newSince,
    },
    subscriptions: {
      byPlan: plans,
      pastDue: plans.reduce((n, p) => n + p.pastDue, 0),
      expiredLast30Days: expired,
    },
    // Pendapatan Qrave (langganan) & transaksi pelanggan lewat gateway, per bulan.
    months: months.map((month) => ({
      month,
      subscriptionRevenue: rp(revenue.get(month) ?? 0),
      onlineSales: rp(online.get(month)?.amount ?? 0),
      onlineTransactions: online.get(month)?.count ?? 0,
    })),
    // Pekerjaan yang menunggu super admin.
    pending,
  };
};

// ---------------------------------------------------------------------------
// Business
// ---------------------------------------------------------------------------

export const listBusinesses = async (query: ListBusinessesQuery) => {
  const { items, total } = await repo.listBusinesses(query);
  return paginated(
    items.map(({ members, _count, subscriptions, ...b }) => ({
      ...b,
      owners: members.map((m) => m.user),
      outletCount: _count.outlets,
      subscription: subscriptions[0] ?? null,
    })),
    total,
    query,
  );
};

export const getBusiness = async (id: string) => {
  const business = await repo.findBusinessDetail(id);
  if (!business) {
    throw new HttpError(404, "business_not_found", undefined, "Business not found");
  }
  // Paket yang benar-benar berlaku (termasuk masa tenggang / sudah lewat).
  const entitlement = await getEntitlement(prisma, id);
  return { ...business, entitlement };
};

// ---------------------------------------------------------------------------
// Antrean "perlu refund"
// ---------------------------------------------------------------------------

export const listNeedsRefund = async (query: NeedsRefundQuery) => {
  const { items, total } = await repo.listNeedsRefund(query);
  return paginated(items, total, query);
};

// Super admin sudah mengembalikan uangnya (dashboard gateway / transfer) → tandai selesai.
export const markRefunded = async (id: string, reference: string, meta: AuditMeta) => {
  await prisma.$transaction(async (tx) => {
    const payment = await repo.findRefundCase(tx, id);
    if (!payment?.refundRequiredAt) {
      throw new HttpError(404, "payment_not_found", undefined, "Payment not found");
    }
    const { count } = await repo.markRefunded(tx, id, reference, new Date());
    if (count === 0) {
      throw new HttpError(409, "already_refunded", undefined, "Payment is already refunded");
    }
    await writeAudit(tx, {
      ...meta,
      action: "payment.needs-refund-resolved",
      entity: "Payment",
      entityId: id,
      businessId: payment.outlet.businessId,
      outletId: payment.outletId,
      newValues: { refundReference: reference },
    });
  });
  return repo.findNeedsRefundById(id);
};

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------

export const listAuditLogs = async (query: ListAuditLogsQuery) => {
  const { items, total } = await repo.listAuditLogs(query);
  return paginated(items, total, query);
};
