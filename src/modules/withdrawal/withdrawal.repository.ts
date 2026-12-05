import { prisma } from "../../config/prisma";
import type { Prisma } from "../../generated/prisma/client";
import type { WithdrawalStatus } from "../../generated/prisma/enums";

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

export const create = (
  tx: Tx,
  data: {
    outletId: string;
    bankAccountId: string;
    requestedById: string;
    amount: Prisma.Decimal;
    adminFee: Prisma.Decimal;
    netAmount: Prisma.Decimal;
  },
) => tx.withdrawal.create({ data });

const bankSelect = {
  select: { bankName: true, accountName: true, accountNumber: true },
} as const;

const select = {
  id: true,
  outletId: true,
  amount: true,
  adminFee: true,
  netAmount: true,
  status: true,
  transferReference: true,
  failureReason: true,
  requestedAt: true,
  processedAt: true,
  completedAt: true,
  bankAccount: bankSelect,
} as const;

// Versi super admin: + outlet, business, peminta.
const adminSelect = {
  ...select,
  outlet: {
    select: {
      id: true,
      name: true,
      business: { select: { id: true, name: true } },
    },
  },
  requestedBy: { select: { id: true, name: true, email: true } },
} as const;

export const findById = (db: Db, id: string) =>
  db.withdrawal.findUnique({ where: { id }, select: adminSelect });

export const list = (
  where: Prisma.WithdrawalWhereInput,
  page: { skip: number; take: number },
  order: "asc" | "desc",
) =>
  prisma.$transaction([
    prisma.withdrawal.findMany({
      where,
      orderBy: { requestedAt: order },
      select: adminSelect,
      ...page,
    }),
    prisma.withdrawal.count({ where }),
  ]);

// Pindah status hanya dari status tertentu. count 0 = status sudah berubah.
export const transition = (
  tx: Tx,
  id: string,
  from: WithdrawalStatus[],
  data: Prisma.WithdrawalUpdateManyMutationInput & { status: WithdrawalStatus },
) => tx.withdrawal.updateMany({ where: { id, status: { in: from } }, data });
