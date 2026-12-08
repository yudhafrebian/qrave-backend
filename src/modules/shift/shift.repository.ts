import type { Prisma } from "../../generated/prisma/client";
import type { prisma } from "../../config/prisma";
import { toSkipTake } from "../../lib/pagination";
import type { ListShiftsQuery } from "./shift.schema";

type Db = typeof prisma | Prisma.TransactionClient;
type Tx = Prisma.TransactionClient;

// Kunci shift yang sedang buka:
// - SHARE  : dipakai transaksi kas (bayar tunai, refund, kas masuk/keluar). Boleh paralel.
// - UPDATE : dipakai tutup shift. Menunggu transaksi kas yang sedang berjalan selesai,
//            dan sebaliknya transaksi kas berikutnya menunggu tutup shift selesai
//            (lalu tidak menemukan shift buka). Jadi tidak ada transaksi yang lolos dari hitungan.
export const lockOpenShiftShared = async (tx: Tx, outletId: string) =>
  (
    await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "CashShift"
      WHERE "outletId" = ${outletId}::uuid AND "status" = 'OPEN'
      FOR SHARE`
  )[0]?.id ?? null;

export const lockOpenShiftForUpdate = async (tx: Tx, outletId: string) =>
  (
    await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "CashShift"
      WHERE "outletId" = ${outletId}::uuid AND "status" = 'OPEN'
      FOR UPDATE`
  )[0]?.id ?? null;

const userName = { select: { id: true, name: true } } as const;

const shiftInclude = {
  openedBy: userName,
  closedBy: userName,
  movements: {
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      type: true,
      amount: true,
      reason: true,
      createdAt: true,
      createdBy: userName,
    },
  },
} satisfies Prisma.CashShiftInclude;

export const findOpenShift = (db: Db, outletId: string) =>
  db.cashShift.findFirst({ where: { outletId, status: "OPEN" }, include: shiftInclude });

export const findShift = (db: Db, outletId: string, shiftId: string) =>
  db.cashShift.findFirst({ where: { id: shiftId, outletId }, include: shiftInclude });

export type ShiftRow = NonNullable<Awaited<ReturnType<typeof findShift>>>;

export const createShift = (tx: Tx, data: Prisma.CashShiftUncheckedCreateInput) =>
  tx.cashShift.create({ data, include: shiftInclude });

export const closeShift = (
  tx: Tx,
  shiftId: string,
  data: Pick<
    Prisma.CashShiftUncheckedUpdateInput,
    "expectedCash" | "countedCash" | "difference" | "closingNotes" | "closedById"
  >,
) =>
  tx.cashShift.update({
    where: { id: shiftId },
    data: { ...data, status: "CLOSED", closedAt: new Date() },
    include: shiftInclude,
  });

export const createMovement = (tx: Tx, data: Prisma.CashMovementUncheckedCreateInput) =>
  tx.cashMovement.create({ data });

// Angka-angka shift. Penjualan = pembayaran yang DICATAT di shift ini (termasuk yang
// kemudian di-refund; refund-nya dihitung terpisah di shift saat refund terjadi).
export const shiftTotals = async (db: Db, shiftId: string) => {
  const [byMethod, cashPaymentRefunds, cashRefunds, movements] = await Promise.all([
    db.payment.groupBy({
      by: ["method"],
      where: { shiftId, status: { in: ["PAID", "REFUNDED"] } },
      _sum: { amount: true },
      _count: { _all: true },
      orderBy: { method: "asc" },
    }),
    db.payment.aggregate({
      where: { refundShiftId: shiftId, method: "CASH" },
      _sum: { amount: true },
      _count: { _all: true },
    }),
    db.cashRefund.aggregate({
      where: { shiftId },
      _sum: { amount: true },
      _count: { _all: true },
    }),
    db.cashMovement.groupBy({
      by: ["type"],
      where: { shiftId },
      _sum: { amount: true },
    }),
  ]);
  return { byMethod, cashPaymentRefunds, cashRefunds, movements };
};

export const findShifts = async (outletId: string, query: ListShiftsQuery, db: Db) => {
  const where: Prisma.CashShiftWhereInput = {
    outletId,
    ...(query.status ? { status: query.status } : {}),
    ...(query.from || query.to
      ? {
          openedAt: {
            ...(query.from ? { gte: new Date(query.from) } : {}),
            ...(query.to ? { lt: new Date(query.to) } : {}),
          },
        }
      : {}),
  };
  const [items, total] = await Promise.all([
    db.cashShift.findMany({
      where,
      orderBy: { openedAt: "desc" },
      ...toSkipTake(query),
      include: { openedBy: userName, closedBy: userName },
    }),
    db.cashShift.count({ where }),
  ]);
  return { items, total };
};
