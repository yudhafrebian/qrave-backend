import { prisma } from "../../config/prisma";
import { Prisma } from "../../generated/prisma/client";
import type { PaymentMethod } from "../../generated/prisma/enums";
import { writeAudit, type AuditMeta } from "../../lib/audit";
import { HttpError } from "../../lib/errors";
import { money, sum, ZERO, type Money } from "../../lib/money";
import { paginated } from "../../lib/pagination";
import { ensureFound } from "../../lib/tenant-guard";
import * as repo from "./shift.repository";
import type {
  CashMovementInput,
  CloseShiftInput,
  ListShiftsQuery,
  OpenShiftInput,
} from "./shift.schema";

// Shift kasir: satu laci per outlet, paling banyak satu shift buka.
//
// Kas yang diharapkan di laci =
//   modal awal + penjualan tunai + kas masuk
//   - kas keluar - refund tunai per item - refund penuh pembayaran tunai
// Saat tutup, kasir menghitung uang (countedCash); selisih = hitung - sistem.
// Kasir menghitung "buta": selama shift buka, KASIR tidak melihat angka sistem
// (supaya tidak menyesuaikan hitungan). MANAGER/OWNER melihat semuanya.

type Tx = Prisma.TransactionClient;
export type OutletRef = { id: string; businessId: string };

const shiftNotOpen = () =>
  new HttpError(
    409,
    "shift_not_open",
    undefined,
    "Open a cashier shift before handling cash",
  );

// Dipakai modul lain di dalam transaksinya ------------------------------------

// Transaksi tunai (bayar tunai, refund tunai): wajib ada shift buka.
export const requireOpenShift = async (tx: Tx, outletId: string) => {
  const id = await repo.lockOpenShiftShared(tx, outletId);
  if (!id) throw shiftNotOpen();
  return id;
};

// Transaksi non-tunai di kasir: dicatat ke shift bila ada (untuk rekap), tidak wajib.
export const currentShiftId = (tx: Tx, outletId: string) =>
  repo.lockOpenShiftShared(tx, outletId);

// Ringkasan -----------------------------------------------------------------

const amountOf = (v: { _sum: { amount: Prisma.Decimal | null } } | undefined): Money =>
  money(v?._sum.amount ?? 0);

const summarize = async (db: typeof prisma | Tx, shift: repo.ShiftRow) => {
  const t = await repo.shiftTotals(db, shift.id);
  const byMethod = t.byMethod.map((m) => ({
    method: m.method as PaymentMethod,
    count: m._count._all,
    amount: money(m._sum.amount ?? 0),
  }));
  const cashSales = byMethod.find((m) => m.method === "CASH")?.amount ?? ZERO;
  const cashIn = amountOf(t.movements.find((m) => m.type === "CASH_IN"));
  const cashOut = amountOf(t.movements.find((m) => m.type === "CASH_OUT"));
  const cashPaymentRefunds = amountOf(t.cashPaymentRefunds);
  const cashRefunds = amountOf(t.cashRefunds);
  const expectedCash = money(shift.openingCash)
    .plus(cashSales)
    .plus(cashIn)
    .minus(cashOut)
    .minus(cashPaymentRefunds)
    .minus(cashRefunds);

  return {
    sales: {
      count: sum(byMethod.map((m) => m.count)).toNumber(),
      total: sum(byMethod.map((m) => m.amount)),
      byMethod,
    },
    cash: {
      openingCash: shift.openingCash,
      cashSales,
      cashIn,
      cashOut,
      cashPaymentRefunds,
      cashRefunds,
      expectedCash,
    },
    refunds: {
      cashRefundCount: t.cashRefunds._count._all,
      paymentRefundCount: t.cashPaymentRefunds._count._all,
    },
  };
};

const present = async (
  db: typeof prisma | Tx,
  shift: repo.ShiftRow,
  canSeeTotals: boolean,
) => {
  const base = {
    id: shift.id,
    status: shift.status,
    openedAt: shift.openedAt,
    closedAt: shift.closedAt,
    openedBy: shift.openedBy,
    closedBy: shift.closedBy,
    openingCash: shift.openingCash,
    openingNotes: shift.openingNotes,
    closingNotes: shift.closingNotes,
    countedCash: shift.countedCash,
    difference: shift.difference,
    movements: shift.movements,
  };
  // Hitung buta: kasir belum boleh melihat angka sistem selama shift masih buka.
  const blind = shift.status === "OPEN" && !canSeeTotals;
  if (blind) return { ...base, blind: true, sales: null, cash: null, refunds: null };
  const s = await summarize(db, shift);
  // Shift yang sudah tutup memakai angka yang dibekukan saat tutup.
  if (shift.status === "CLOSED" && shift.expectedCash !== null) {
    s.cash.expectedCash = shift.expectedCash;
  }
  return { ...base, blind: false, ...s };
};

// Endpoint ------------------------------------------------------------------

export const getCurrentShift = async (outletId: string, canSeeTotals: boolean) => {
  const shift = await repo.findOpenShift(prisma, outletId);
  return shift ? present(prisma, shift, canSeeTotals) : null;
};

export const getShift = async (outletId: string, shiftId: string) =>
  present(prisma, ensureFound(await repo.findShift(prisma, outletId, shiftId)), true);

export const listShifts = async (outletId: string, query: ListShiftsQuery) => {
  const { items, total } = await repo.findShifts(outletId, query, prisma);
  return paginated(items, total, query);
};

export const openShift = async (
  outlet: OutletRef,
  input: OpenShiftInput,
  actor: { userId: string; meta: AuditMeta },
  canSeeTotals: boolean,
) => {
  try {
    const shift = await prisma.$transaction(async (tx) => {
      if (await repo.lockOpenShiftShared(tx, outlet.id)) throw shiftAlreadyOpen();
      const shift = await repo.createShift(tx, {
        outletId: outlet.id,
        openedById: actor.userId,
        openingCash: input.openingCash,
        openingNotes: input.notes ?? null,
      });
      await writeAudit(tx, {
        ...actor.meta,
        action: "shift.open",
        entity: "CashShift",
        entityId: shift.id,
        businessId: outlet.businessId,
        outletId: outlet.id,
        newValues: { openingCash: shift.openingCash },
      });
      return shift;
    });
    return present(prisma, shift, canSeeTotals);
  } catch (err) {
    // Dua kasir membuka shift bersamaan: partial unique index menolak yang kedua.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw shiftAlreadyOpen();
    }
    throw err;
  }
};

const shiftAlreadyOpen = () =>
  new HttpError(409, "shift_already_open", undefined, "A cashier shift is already open");

export const closeShift = async (
  outlet: OutletRef,
  input: CloseShiftInput,
  actor: { userId: string; meta: AuditMeta },
) => {
  const closed = await prisma.$transaction(async (tx) => {
    const shiftId = await repo.lockOpenShiftForUpdate(tx, outlet.id);
    if (!shiftId) throw shiftNotOpen();
    const shift = ensureFound(await repo.findShift(tx, outlet.id, shiftId));
    const { cash } = await summarize(tx, shift);
    const countedCash = money(input.countedCash);
    const difference = countedCash.minus(cash.expectedCash);

    const closed = await repo.closeShift(tx, shiftId, {
      expectedCash: cash.expectedCash,
      countedCash,
      difference,
      closingNotes: input.notes ?? null,
      closedById: actor.userId,
    });
    await writeAudit(tx, {
      ...actor.meta,
      action: "shift.close",
      entity: "CashShift",
      entityId: shiftId,
      businessId: outlet.businessId,
      outletId: outlet.id,
      newValues: { expectedCash: cash.expectedCash, countedCash, difference },
    });
    return closed;
  });
  // Setelah ditutup, kasir boleh melihat hasilnya.
  return present(prisma, closed, true);
};

export const addCashMovement = async (
  outlet: OutletRef,
  input: CashMovementInput,
  actor: { userId: string; meta: AuditMeta },
) =>
  prisma.$transaction(async (tx) => {
    const shiftId = await requireOpenShift(tx, outlet.id);
    if (input.type === "CASH_OUT") {
      const shift = ensureFound(await repo.findShift(tx, outlet.id, shiftId));
      const { cash } = await summarize(tx, shift);
      if (money(input.amount).greaterThan(cash.expectedCash)) {
        throw new HttpError(
          409,
          "insufficient_drawer_cash",
          { amount: [`maximum_${cash.expectedCash.toString()}`] },
          "Not enough cash in the drawer",
        );
      }
    }
    const movement = await repo.createMovement(tx, {
      shiftId,
      outletId: outlet.id,
      type: input.type,
      amount: input.amount,
      reason: input.reason,
      createdById: actor.userId,
    });
    await writeAudit(tx, {
      ...actor.meta,
      action: input.type === "CASH_IN" ? "shift.cash-in" : "shift.cash-out",
      entity: "CashMovement",
      entityId: movement.id,
      businessId: outlet.businessId,
      outletId: outlet.id,
      newValues: { shiftId, amount: movement.amount },
      description: input.reason,
    });
    return movement;
  });
