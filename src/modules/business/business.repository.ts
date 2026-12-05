import { prisma } from "../../config/prisma";
import type { Prisma } from "../../generated/prisma/client";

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

export const findBusinessById = (db: Db, businessId: string) =>
  db.business.findUnique({ where: { id: businessId } });

export const updateBusiness = (tx: Tx, businessId: string, data: Prisma.BusinessUpdateInput) =>
  tx.business.update({ where: { id: businessId }, data });

// Business tempat user jadi anggota business ATAU anggota salah satu outlet aktif.
export const findBusinessesForUser = (userId: string) =>
  prisma.business.findMany({
    where: {
      active: true,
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

export const findOutlets = (businessId: string) =>
  prisma.outlet.findMany({ where: { businessId }, orderBy: { createdAt: "asc" } });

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
