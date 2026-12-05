import { prisma } from "../../config/prisma";
import type { Prisma } from "../../generated/prisma/client";
import type { BankAccountStatus } from "../../generated/prisma/enums";

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

// Rekening "aktif" = menunggu verifikasi atau sudah terverifikasi (maks. 1 per outlet).
export const ACTIVE_STATUSES: BankAccountStatus[] = [
  "PENDING_VERIFICATION",
  "VERIFIED",
];

// Kunci outlet: ganti rekening & tarik dana untuk outlet yang sama antre di sini.
export const lockOutlet = (tx: Tx, outletId: string) =>
  tx.$queryRaw`SELECT "id" FROM "Outlet" WHERE "id" = ${outletId}::uuid FOR UPDATE`;

export const findOutletName = async (outletId: string) =>
  (
    await prisma.outlet.findUniqueOrThrow({
      where: { id: outletId },
      select: { name: true },
    })
  ).name;

export const findActive = (db: Db, outletId: string) =>
  db.bankAccount.findFirst({
    where: { outletId, status: { in: ACTIVE_STATUSES } },
  });

// Rekening terakhir (termasuk REJECTED) supaya owner tahu alasan penolakan.
export const findLatest = (outletId: string) =>
  prisma.bankAccount.findFirst({
    where: { outletId, status: { not: "INACTIVE" } },
    orderBy: { createdAt: "desc" },
  });

export const deactivate = (tx: Tx, id: string) =>
  tx.bankAccount.update({ where: { id }, data: { status: "INACTIVE" } });

export const create = (
  tx: Tx,
  data: {
    outletId: string;
    bankName: string;
    accountName: string;
    accountNumber: string;
  },
) => tx.bankAccount.create({ data });

export const hasActiveWithdrawal = async (tx: Tx, outletId: string) =>
  (await tx.withdrawal.count({
    where: { outletId, status: { in: ["PENDING", "PROCESSING"] } },
  })) > 0;

// ---------------------------------------------------------------------------
// Super admin
// ---------------------------------------------------------------------------

const adminSelect = {
  id: true,
  bankName: true,
  accountName: true,
  accountNumber: true,
  status: true,
  verifiedAt: true,
  rejectionReason: true,
  createdAt: true,
  outlet: {
    select: {
      id: true,
      name: true,
      business: { select: { id: true, name: true } },
    },
  },
} as const;

export const list = (
  where: Prisma.BankAccountWhereInput,
  page: { skip: number; take: number },
) =>
  prisma.$transaction([
    prisma.bankAccount.findMany({
      where,
      orderBy: { createdAt: "asc" }, // antrean: yang paling lama menunggu dulu
      select: adminSelect,
      ...page,
    }),
    prisma.bankAccount.count({ where }),
  ]);

export const findWithOutlet = (db: Db, id: string) =>
  db.bankAccount.findUnique({ where: { id }, select: adminSelect });

// Pindah status hanya dari PENDING_VERIFICATION. count 0 = sudah diproses / diganti owner.
export const review = (
  tx: Tx,
  id: string,
  data:
    | { status: "VERIFIED"; verifiedAt: Date }
    | { status: "REJECTED"; rejectionReason: string },
) =>
  tx.bankAccount.updateMany({
    where: { id, status: "PENDING_VERIFICATION" },
    data,
  });
