import { prisma } from "../../config/prisma";
import type { Prisma } from "../../generated/prisma/client";
import type { OutletRole } from "../../generated/prisma/enums";
import { toSkipTake } from "../../lib/pagination";
import type { ListOutletMembersQuery } from "./outlet.schema";

// Semua query Prisma modul outlet ada di sini.
// Parameter `db` diisi `tx` bila dipanggil di dalam transaction.
type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

export const memberSelect = {
  id: true,
  role: true,
  createdAt: true,
  // emailVerifiedAt null = staf belum mengaktifkan akun (belum membuat password).
  user: { select: { id: true, name: true, email: true, avatarUrl: true, emailVerifiedAt: true } },
} satisfies Prisma.OutletMemberSelect;

// ---------------------------------------------------------------------------
// Akun staf
// ---------------------------------------------------------------------------

export const findUserByEmail = (db: Db, email: string) =>
  db.user.findUnique({ where: { email }, select: { id: true, name: true, email: true, active: true } });

// Akun dibuat owner/manager: tanpa password & belum terverifikasi.
// Staf mengaktifkan sendiri lewat link di email.
export const createPendingUser = (tx: Tx, data: { email: string; name: string }) =>
  tx.user.create({ data, select: { id: true, name: true, email: true, active: true } });

// Nama outlet & business untuk isi email.
export const findOutletPlace = (db: Db, outletId: string) =>
  db.outlet.findUniqueOrThrow({
    where: { id: outletId },
    select: { name: true, business: { select: { name: true } } },
  });

export const findMemberAccount = (db: Db, outletId: string, memberId: string) =>
  db.outletMember.findFirst({
    where: { id: memberId, outletId },
    select: {
      id: true,
      role: true,
      user: {
        select: { id: true, name: true, email: true, active: true, passwordHash: true, emailVerifiedAt: true },
      },
    },
  });

// ---------------------------------------------------------------------------
// Outlet
// ---------------------------------------------------------------------------

export const findOutletById = (db: Db, outletId: string) =>
  db.outlet.findUnique({ where: { id: outletId } });

export const updateOutlet = (tx: Tx, outletId: string, data: Prisma.OutletUpdateInput) =>
  tx.outlet.update({ where: { id: outletId }, data });

// Kunci row outlet sampai transaction selesai.
export const lockOutlet = (tx: Tx, outletId: string) =>
  tx.$queryRaw`SELECT "id" FROM "Outlet" WHERE "id" = ${outletId}::uuid FOR UPDATE`;

// ---------------------------------------------------------------------------
// Charge setting
// ---------------------------------------------------------------------------

// Setting yang berlaku pada waktu `at`.
export const findActiveChargeSetting = (db: Db, outletId: string, at: Date) =>
  db.outletChargeSetting.findFirst({
    where: {
      outletId,
      effectiveFrom: { lte: at },
      OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: at } }],
    },
    orderBy: { effectiveFrom: "desc" },
  });

export const closeRunningChargeSettings = (tx: Tx, outletId: string, at: Date) =>
  tx.outletChargeSetting.updateMany({
    where: { outletId, effectiveUntil: null },
    data: { effectiveUntil: at },
  });

export const createChargeSetting = (
  tx: Tx,
  data: Prisma.OutletChargeSettingUncheckedCreateInput,
) => tx.outletChargeSetting.create({ data });

// ---------------------------------------------------------------------------
// Outlet member
// ---------------------------------------------------------------------------

export const findOutletMembers = (outletId: string, query: ListOutletMembersQuery) => {
  const where: Prisma.OutletMemberWhereInput = {
    outletId,
    ...(query.role ? { role: query.role } : {}),
    ...(query.search
      ? {
          user: {
            OR: [
              { name: { contains: query.search, mode: "insensitive" } },
              { email: { contains: query.search, mode: "insensitive" } },
            ],
          },
        }
      : {}),
  };
  return prisma.$transaction([
    prisma.outletMember.findMany({
      where,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: memberSelect,
      ...toSkipTake(query),
    }),
    prisma.outletMember.count({ where }),
  ]);
};

export const findOutletMember = (db: Db, outletId: string, userId: string) =>
  db.outletMember.findUnique({ where: { outletId_userId: { outletId, userId } } });

// Filter outletId wajib: member id dari outlet lain dianggap tidak ada.
export const findOutletMemberById = (db: Db, outletId: string, memberId: string) =>
  db.outletMember.findFirst({ where: { id: memberId, outletId } });

export const findBusinessMember = (db: Db, businessId: string, userId: string) =>
  db.businessMember.findUnique({ where: { businessId_userId: { businessId, userId } } });

export const createOutletMember = (tx: Tx, outletId: string, userId: string, role: OutletRole) =>
  tx.outletMember.create({ data: { outletId, userId, role }, select: memberSelect });

export const updateOutletMemberRole = (tx: Tx, memberId: string, role: OutletRole) =>
  tx.outletMember.update({ where: { id: memberId }, data: { role }, select: memberSelect });

export const deleteOutletMember = (tx: Tx, memberId: string) =>
  tx.outletMember.delete({ where: { id: memberId } });
