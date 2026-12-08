import { env } from "../../config/env";
import { prisma } from "../../config/prisma";
import type { Prisma } from "../../generated/prisma/client";
import { money } from "../../lib/money";
import { paginated, toSkipTake } from "../../lib/pagination";
import type { ListBalanceTransactionsQuery } from "./balance.schema";
import * as repo from "./balance.repository";
import { HttpError } from "../../lib/errors";
import { logger } from "../../lib/logger";

type Tx = Prisma.TransactionClient;
const DAY_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Dipanggil payment.service DI DALAM transaction pembayaran
// ---------------------------------------------------------------------------

// Pembayaran online lunas → saldo pending outlet.
export const creditOnlinePayment = async (
  tx: Tx,
  p: {
    id: string;
    outletId: string;
    amount: Prisma.Decimal;
    reference: string;
  },
) => {
  const balance = await repo.lockBalance(tx, p.outletId);
  await repo.createEntry(tx, {
    outletId: p.outletId,
    balanceId: balance.id,
    paymentId: p.id,
    type: "PAYMENT_CREDIT",
    status: "PENDING",
    amount: p.amount,
    reference: p.reference,
    description: "Pembayaran online",
    availableAt: new Date(Date.now() + env.BALANCE_HOLD_DAYS * DAY_MS),
  });
  await repo.changeBalance(tx, balance.id, { pending: p.amount });
};

export type RefundDebitResult =
  | "REVERSED_PENDING"
  | "DEBITED"
  | "OUTSTANDING"
  | null;

// Pembayaran online di-refund → tarik kembali dari saldo.
export const debitRefundedPayment = async (
  tx: Tx,
  p: { id: string; outletId: string },
): Promise<RefundDebitResult> => {
  // Kunci saldo DULU, baru baca kredit: job settlement tidak bisa menyelip di tengah.
  const balance = await repo.lockBalance(tx, p.outletId);
  const credit = await repo.findEntry(tx, p.id, "PAYMENT_CREDIT");
  // Tanpa kredit = dibayar sebelum P7. Sudah ada debit = notifikasi duplikat.
  if (!credit || credit.status === "REVERSED") return null;
  if (await repo.findEntry(tx, p.id, "REFUND_DEBIT")) return null;

  const debit = {
    outletId: p.outletId,
    balanceId: balance.id,
    paymentId: p.id,
    type: "REFUND_DEBIT" as const,
    amount: credit.amount,
    reference: credit.reference,
    description: "Refund pembayaran online",
  };

  // Dana masih ditahan: cukup batalkan kreditnya.
  if (credit.status === "PENDING") {
    await repo.setEntryStatus(tx, credit.id, "PENDING", "REVERSED");
    await repo.changeBalance(tx, balance.id, {
      pending: credit.amount.negated(),
    });
    await repo.createEntry(tx, { ...debit, status: "COMPLETED" });
    return "REVERSED_PENDING";
  }

  // Sudah cair: potong saldo tersedia.
  if (balance.availableBalance.greaterThanOrEqualTo(credit.amount)) {
    await repo.changeBalance(tx, balance.id, {
      available: credit.amount.negated(),
    });
    await repo.createEntry(tx, { ...debit, status: "COMPLETED" });
    return "DEBITED";
  }

  // Saldo kurang (sudah ditarik): jadi utang, dipotong job saat saldo cukup.
  await repo.createEntry(tx, { ...debit, status: "PENDING" });
  return "OUTSTANDING";
};

// ---------------------------------------------------------------------------
// Job settlement (scheduler / tombol super admin). Aman dijalankan paralel.
// ---------------------------------------------------------------------------

const BATCH = 500;

export const settleDueBalances = async (now = new Date()) => {
  let settled = 0;
  let debited = 0;

  // Satu entri gagal tidak menghentikan entri lain; yang gagal dicoba lagi di putaran berikutnya.
  const attempt = async (entryId: string, run: () => Promise<boolean>) => {
    try {
      return await run();
    } catch (err) {
      logger.error({ err, entryId }, "jobs: settlement entri gagal");
      return false;
    }
  };

  for (const c of await repo.findDueCredits(now, BATCH)) {
    const ok = await attempt(c.id, () => prisma.$transaction(async (tx) => {
      const balance = await repo.lockBalance(tx, c.outletId);
      const { count } = await repo.setEntryStatus(
        tx,
        c.id,
        "PENDING",
        "COMPLETED",
      );
      if (count === 0) return false; // sudah di-settle / di-refund
      await repo.changeBalance(tx, balance.id, {
        pending: c.amount.negated(),
        available: c.amount,
      });
      return true;
    }));
    if (ok) settled++;
  }

  // Utang refund dilunasi dari saldo tersedia (yang paling lama dulu).
  for (const d of await repo.findOutstandingDebits(BATCH)) {
    const ok = await attempt(d.id, () => prisma.$transaction(async (tx) => {
      const balance = await repo.lockBalance(tx, d.outletId);
      if (balance.availableBalance.lessThan(d.amount)) return false;
      const { count } = await repo.setEntryStatus(
        tx,
        d.id,
        "PENDING",
        "COMPLETED",
      );
      if (count === 0) return false;
      await repo.changeBalance(tx, balance.id, {
        available: d.amount.negated(),
      });
      return true;
    }));
    if (ok) debited++;
  }

  return { settled, debited };
};

// ---------------------------------------------------------------------------
// Endpoint outlet
// ---------------------------------------------------------------------------

export const getBalance = async (outletId: string) => {
  const [balance, debts, next] = await Promise.all([
    repo.findBalance(outletId),
    repo.sumOutstandingDebits(outletId),
    repo.findNextCredit(outletId),
  ]);
  return {
    availableBalance: balance?.availableBalance ?? money(0),
    pendingBalance: balance?.pendingBalance ?? money(0),
    // Refund yang belum tertutup saldo. Withdrawal (P8) diblok selama > 0.
    outstandingRefund: debts._sum.amount ?? money(0),
    currency: balance?.currency ?? "IDR",
    nextSettlementAt: next?.availableAt ?? null,
  };
};

export const listTransactions = async (
  outletId: string,
  q: ListBalanceTransactionsQuery,
) => {
  const where: Prisma.OutletBalanceTransactionWhereInput = {
    outletId,
    ...(q.type && { type: q.type }),
    ...(q.status && { status: q.status }),
    ...((q.from || q.to) && {
      createdAt: { ...(q.from && { gte: q.from }), ...(q.to && { lt: q.to }) },
    }),
  };
  const [items, total] = await repo.listEntries(where, toSkipTake(q));
  return paginated(items, total, q);
};

// ---------------------------------------------------------------------------
// Penarikan dana (dipanggil withdrawal.service DI DALAM transaction)
// ---------------------------------------------------------------------------

type WithdrawalRef = { id: string; outletId: string; amount: Prisma.Decimal; description: string };

// Ajukan penarikan: saldo available langsung dikurangi (ditahan selama diproses).
export const debitForWithdrawal = async (tx: Tx, w: WithdrawalRef) => {
  const balance = await repo.lockBalance(tx, w.outletId);
  if (await repo.hasOutstandingDebit(tx, w.outletId)) {
    throw new HttpError(409, "outstanding_refund", undefined, "There is an unpaid refund, withdrawal is not available yet");
  }
  if (balance.availableBalance.lessThan(w.amount)) {
    throw new HttpError(
      409,
      "insufficient_balance",
      { availableBalance: [balance.availableBalance.toString()] },
      "Available balance is not enough",
    );
  }
  await repo.createEntry(tx, {
    outletId: w.outletId,
    balanceId: balance.id,
    withdrawalId: w.id,
    type: "WITHDRAWAL_DEBIT",
    status: "PENDING",
    amount: w.amount,
    description: w.description,
  });
  await repo.changeBalance(tx, balance.id, { available: w.amount.negated() });
};

// Sudah ditransfer ke owner.
export const completeWithdrawalDebit = (tx: Tx, withdrawalId: string) =>
  repo.setWithdrawalDebitStatus(tx, withdrawalId, "PENDING", "COMPLETED");

// Ditolak / gagal: kembalikan saldo.
export const reverseWithdrawal = async (tx: Tx, w: WithdrawalRef) => {
  const balance = await repo.lockBalance(tx, w.outletId);
  const { count } = await repo.setWithdrawalDebitStatus(tx, w.id, "PENDING", "REVERSED");
  if (count === 0) return; // sudah dikembalikan sebelumnya
  await repo.createEntry(tx, {
    outletId: w.outletId,
    balanceId: balance.id,
    withdrawalId: w.id,
    type: "WITHDRAWAL_REVERSAL",
    status: "COMPLETED",
    amount: w.amount,
    description: w.description,
  });
  await repo.changeBalance(tx, balance.id, { available: w.amount });
};