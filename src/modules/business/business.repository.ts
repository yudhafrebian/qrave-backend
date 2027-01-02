import { prisma } from "../../config/prisma";
import type { Prisma } from "../../generated/prisma/client";
import { toSkipTake } from "../../lib/pagination";
import type { ListOutletsQuery } from "./business.schema";

// Semua query Prisma modul business ada di sini.
// Parameter `db` diisi `tx` bila dipanggil di dalam transaction.
type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

export const memberSelect = {
  id: true,
  role: true,
  createdAt: true,
  user: { select: { id: true, name: true, email: true, avatarUrl: true } },
} satisfies Prisma.BusinessMemberSelect;

// ---------------------------------------------------------------------------
// User
// ---------------------------------------------------------------------------

export const findUserByEmail = (email: string) =>
  prisma.user.findUnique({ where: { email }, select: { id: true, active: true } });

// ---------------------------------------------------------------------------
// Business
// ---------------------------------------------------------------------------

export const createBusinessWithOwner = (
  tx: Tx,
  data: Omit<Prisma.BusinessCreateInput, "members">,
  ownerId: string,
) =>
  tx.business.create({
    data: { ...data, members: { create: { userId: ownerId, role: "OWNER" } } },
  });

// User menjadi OWNER di business yang sedang disuspend?
export const ownsSuspendedBusiness = async (userId: string) =>
  (await prisma.businessMember.count({
    where: { userId, role: "OWNER", business: { active: false, closedAt: null } },
  })) > 0;

// Hal yang menghalangi business ditutup. Dicek ulang di dalam transaction saat menutup.
export const findCloseBlockers = async (db: Db, businessId: string) => {
  const outlet = { businessId };
  const [balances, pendingWithdrawals, openShifts, pendingPayments] = await Promise.all([
    db.outletBalance.findMany({
      where: {
        outlet,
        OR: [{ availableBalance: { not: 0 } }, { pendingBalance: { not: 0 } }],
      },
      select: {
        outletId: true,
        availableBalance: true,
        pendingBalance: true,
        outlet: { select: { name: true } },
      },
    }),
    db.withdrawal.count({ where: { outlet, status: { in: ["PENDING", "PROCESSING"] } } }),
    db.cashShift.count({ where: { outlet, status: "OPEN" } }),
    db.payment.count({ where: { outlet, status: "PENDING" } }),
  ]);
  return { balances, pendingWithdrawals, openShifts, pendingPayments };
};

export const closeBusiness = (tx: Tx, businessId: string, at: Date) =>
  tx.business.update({
    where: { id: businessId },
    data: { active: false, closedAt: at },
    select: { id: true, name: true, active: true, closedAt: true },
  });

export const findOutletIds = async (db: Db, businessId: string) =>
  (await db.outlet.findMany({ where: { businessId }, select: { id: true } })).map((o) => o.id);

export const findBusinessById = (db: Db, businessId: string) =>
  db.business.findUnique({ where: { id: businessId } });

export const updateBusiness = (tx: Tx, businessId: string, data: Prisma.BusinessUpdateInput) =>
  tx.business.update({ where: { id: businessId }, data });

// Business tempat user jadi anggota business ATAU anggota salah satu outlet aktif.
// Business yang disuspend tetap ikut (ditandai), supaya frontend bisa menampilkan alasannya.
export const findBusinessesForUser = (userId: string) =>
  prisma.business.findMany({
    where: {
      closedAt: null,
      OR: [
        { members: { some: { userId } } },
        { outlets: { some: { active: true, members: { some: { userId } } } } },
      ],
    },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      name: true,
      slug: true,
      active: true,
      members: { where: { userId }, select: { role: true } },
      outlets: {
        where: { active: true },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          name: true,
          code: true,
          members: { where: { userId }, select: { role: true } },
        },
      },
    },
  });

// ---------------------------------------------------------------------------
// Business member
// ---------------------------------------------------------------------------

export const findBusinessMembers = (businessId: string) =>
  prisma.businessMember.findMany({
    where: { businessId },
    orderBy: { createdAt: "asc" },
    select: memberSelect,
  });

export const findBusinessMember = (db: Db, businessId: string, userId: string) =>
  db.businessMember.findUnique({ where: { businessId_userId: { businessId, userId } } });

// Filter businessId wajib: member id dari business lain dianggap tidak ada.
export const findBusinessMemberById = (db: Db, businessId: string, memberId: string) =>
  db.businessMember.findFirst({ where: { id: memberId, businessId } });

export const createBusinessAdmin = (tx: Tx, businessId: string, userId: string) =>
  tx.businessMember.create({
    data: { businessId, userId, role: "ADMIN" },
    select: memberSelect,
  });

export const deleteBusinessMember = (tx: Tx, memberId: string) =>
  tx.businessMember.delete({ where: { id: memberId } });

// Hapus keanggotaan outlet user di seluruh outlet business ini.
export const deleteOutletMembershipsInBusiness = (tx: Tx, businessId: string, userId: string) =>
  tx.outletMember.deleteMany({ where: { userId, outlet: { businessId } } });

// ---------------------------------------------------------------------------
// Outlet (dari konteks business)
// ---------------------------------------------------------------------------

export const findOutlets = (businessId: string, query: ListOutletsQuery) => {
  const where: Prisma.OutletWhereInput = {
    businessId,
    ...(query.active !== undefined ? { active: query.active } : {}),
    ...(query.search
      ? {
          OR: [
            { name: { contains: query.search, mode: "insensitive" } },
            { code: { contains: query.search, mode: "insensitive" } },
          ],
        }
      : {}),
  };
  return prisma.$transaction([
    prisma.outlet.findMany({
      where,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      ...toSkipTake(query),
    }),
    prisma.outlet.count({ where }),
  ]);
};

// Filter businessId wajib: outlet business lain dianggap tidak ada.
export const findOutletInBusiness = (db: Db, businessId: string, outletId: string) =>
  db.outlet.findFirst({ where: { id: outletId, businessId } });

// Outlet baru selalu disertai saldo 0 dan charge setting default (NONE).
export const createOutletWithDefaults = (
  tx: Tx,
  businessId: string,
  data: Omit<Prisma.OutletUncheckedCreateInput, "businessId">,
) =>
  tx.outlet.create({
    data: { ...data, businessId, balance: { create: {} }, chargeSettings: { create: {} } },
  });

export const setOutletActive = (tx: Tx, outletId: string, active: boolean) =>
  tx.outlet.update({ where: { id: outletId }, data: { active } });
