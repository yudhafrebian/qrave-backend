import { prisma } from "../../config/prisma";
import type { Prisma } from "../../generated/prisma/client";
import type {
  BalanceTransactionStatus,
  BalanceTransactionType,
} from "../../generated/prisma/enums";

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

// Pastikan row saldo ada, lalu kunci sampai transaction selesai.
// INSERT ... ON CONFLICT aman bila dua kredit pertama datang bersamaan.
export const lockBalance = async (tx: Tx, outletId: string) => {
  await tx.$executeRaw`
    INSERT INTO "OutletBalance" ("id", "outletId", "updatedAt")
    VALUES (gen_random_uuid(), ${outletId}::uuid, now())
    ON CONFLICT ("outletId") DO NOTHING`;
  await tx.$queryRaw`SELECT "id" FROM "OutletBalance" WHERE "outletId" = ${outletId}::uuid FOR UPDATE`;
  return tx.outletBalance.findUniqueOrThrow({ where: { outletId } });
};

// Delta boleh negatif. CHECK constraint di DB menjaga saldo tidak minus.
export const changeBalance = (
  tx: Tx,
  balanceId: string,
  delta: { available?: Prisma.Decimal; pending?: Prisma.Decimal },
) =>
  tx.outletBalance.update({
    where: { id: balanceId },
    data: {
      ...(delta.available && {
        availableBalance: { increment: delta.available },
      }),
      ...(delta.pending && { pendingBalance: { increment: delta.pending } }),
    },
  });

export const createEntry = (
  tx: Tx,
  data: {
    outletId: string;
    balanceId: string;
    paymentId?: string;
    type: BalanceTransactionType;
    status: BalanceTransactionStatus;
    amount: Prisma.Decimal;
    reference?: string | null;
    description?: string;
    availableAt?: Date;
    withdrawalId?: string;
  },
) => tx.outletBalanceTransaction.create({ data });

export const hasOutstandingDebit = async (db: Db, outletId: string) =>
  (await db.outletBalanceTransaction.count({
    where: { outletId, type: "REFUND_DEBIT", status: "PENDING" },
  })) > 0;

export const setWithdrawalDebitStatus = (
  tx: Tx,
  withdrawalId: string,
  from: BalanceTransactionStatus,
  to: BalanceTransactionStatus,
) =>
  tx.outletBalanceTransaction.updateMany({
    where: { withdrawalId, type: "WITHDRAWAL_DEBIT", status: from },
    data: { status: to },
  });

export const findEntry = (
  db: Db,
  paymentId: string,
  type: BalanceTransactionType,
) => db.outletBalanceTransaction.findFirst({ where: { paymentId, type } });

// Pindah status hanya dari status tertentu → count 0 = sudah diproses pihak lain.
export const setEntryStatus = (
  tx: Tx,
  id: string,
  from: BalanceTransactionStatus,
  to: BalanceTransactionStatus,
) =>
  tx.outletBalanceTransaction.updateMany({
    where: { id, status: from },
    data: { status: to },
  });

export const findDueCredits = (now: Date, take: number) =>
  prisma.outletBalanceTransaction.findMany({
    where: {
      type: "PAYMENT_CREDIT",
      status: "PENDING",
      availableAt: { lte: now },
    },
    orderBy: { availableAt: "asc" },
    take,
    select: { id: true, outletId: true, amount: true },
  });

export const findOutstandingDebits = (take: number) =>
  prisma.outletBalanceTransaction.findMany({
    where: { type: "REFUND_DEBIT", status: "PENDING" },
    orderBy: { createdAt: "asc" },
    take,
    select: { id: true, outletId: true, amount: true },
  });

export const findBalance = (outletId: string) =>
  prisma.outletBalance.findUnique({ where: { outletId } });

export const sumOutstandingDebits = (outletId: string) =>
  prisma.outletBalanceTransaction.aggregate({
    where: { outletId, type: "REFUND_DEBIT", status: "PENDING" },
    _sum: { amount: true },
  });

export const findNextCredit = (outletId: string) =>
  prisma.outletBalanceTransaction.findFirst({
    where: { outletId, type: "PAYMENT_CREDIT", status: "PENDING" },
    orderBy: { availableAt: "asc" },
    select: { availableAt: true },
  });

const entrySelect = {
  id: true,
  type: true,
  status: true,
  amount: true,
  reference: true,
  description: true,
  paymentId: true,
  withdrawalId: true,
  availableAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

export const listEntries = (
  where: Prisma.OutletBalanceTransactionWhereInput,
  page: { skip: number; take: number },
) =>
  prisma.$transaction([
    prisma.outletBalanceTransaction.findMany({
      where,
      orderBy: { createdAt: "desc" },
      select: entrySelect,
      ...page,
    }),
    prisma.outletBalanceTransaction.count({ where }),
  ]);
