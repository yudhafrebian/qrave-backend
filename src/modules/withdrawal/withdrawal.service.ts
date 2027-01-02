import { env } from "../../config/env";
import { prisma } from "../../config/prisma";
import type { Prisma } from "../../generated/prisma/client";
import type { WithdrawalStatus } from "../../generated/prisma/enums";
import { writeAudit, type AuditMeta } from "../../lib/audit";
import { decrypt, maskTail } from "../../lib/crypto";
import { HttpError, notFoundError } from "../../lib/errors";
import { money } from "../../lib/money";
import { notifyBusinessOwners, rupiah } from "../../lib/notify";
import { paginated, toSkipTake } from "../../lib/pagination";
import {
  completeWithdrawalDebit,
  debitForWithdrawal,
  reverseWithdrawal,
} from "../balance/balance.service";
import * as bankRepo from "../bank-account/bank-account.repository";
import { withdrawalInProgress } from "../bank-account/bank-account.service";
import { consumeOtp, verifyOtp } from "../otp/otp.service";
import type {
  ListWithdrawalsQuery,
  RequestWithdrawalInput,
} from "./withdrawal.schema";
import * as repo from "./withdrawal.repository";

type OutletRef = { id: string; businessId: string };
type Row = NonNullable<Awaited<ReturnType<typeof repo.findById>>>;

const bankLabel = (
  b: { bankName: string; accountNumber: string },
  full = false,
) => {
  const number = decrypt(b.accountNumber);
  return `${b.bankName} ${full ? number : maskTail(number)}`;
};

// Owner/manager: nomor rekening ter-mask, tanpa data internal.
const toPublic = ({ bankAccount, outlet: _o, requestedBy, ...w }: Row) => ({
  ...w,
  requestedBy: requestedBy && { id: requestedBy.id, name: requestedBy.name },
  bankAccount: {
    bankName: bankAccount.bankName,
    accountName: bankAccount.accountName,
    accountNumberMasked: maskTail(decrypt(bankAccount.accountNumber)),
  },
});

// Super admin: nomor lengkap untuk transfer.
const toAdmin = ({ bankAccount, ...w }: Row) => ({
  ...w,
  bankAccount: {
    ...bankAccount,
    accountNumber: decrypt(bankAccount.accountNumber),
  },
});

// ---------------------------------------------------------------------------
// Owner: ajukan penarikan
// ---------------------------------------------------------------------------

export const requestWithdrawal = async (
  outlet: OutletRef,
  user: { id: string },
  input: RequestWithdrawalInput,
  meta: AuditMeta,
) => {
  const amount = money(input.amount);
  const fee = money(env.WITHDRAWAL_FEE);
  const minimum = Math.max(env.WITHDRAWAL_MIN_AMOUNT, env.WITHDRAWAL_FEE + 1);
  if (amount.lessThan(minimum)) {
    throw new HttpError(
      400,
      "amount_too_small",
      { amount: [`minimum_${minimum}`] },
      `Minimum withdrawal is ${minimum}`,
    );
  }

  // Cek kode di luar transaction: salah tebak tetap dihitung.
  const otpId = await verifyOtp(user.id, "WITHDRAWAL", input.otpCode);

  const withdrawal = await prisma.$transaction(async (tx) => {
    await bankRepo.lockOutlet(tx, outlet.id);

    const bank = await bankRepo.findActive(tx, outlet.id);
    if (!bank || bank.status !== "VERIFIED") {
      throw new HttpError(
        409,
        "bank_account_not_verified",
        undefined,
        "Add a bank account and wait for verification first",
      );
    }
    if (await bankRepo.hasActiveWithdrawal(tx, outlet.id))
      throw withdrawalInProgress();

    const created = await repo.create(tx, {
      outletId: outlet.id,
      bankAccountId: bank.id,
      requestedById: user.id,
      amount,
      adminFee: fee,
      netAmount: amount.minus(fee),
    });
    // Cek saldo & utang refund + potong saldo (lempar 409 bila tidak cukup → semua rollback).
    await debitForWithdrawal(tx, {
      id: created.id,
      outletId: outlet.id,
      amount,
      description: `Penarikan ke ${bankLabel(bank)}`,
    });
    // Kode baru dianggap terpakai kalau semua di atas berhasil.
    await consumeOtp(tx, otpId);

    await writeAudit(tx, {
      ...meta,
      action: "withdrawal.request",
      entity: "Withdrawal",
      entityId: created.id,
      businessId: outlet.businessId,
      outletId: outlet.id,
      newValues: {
        amount,
        adminFee: fee,
        netAmount: created.netAmount,
        bankAccountId: bank.id,
      },
    });
    return (await repo.findById(tx, created.id))!;
  });

  await notifyBusinessOwners(outlet.businessId, "Penarikan dana diajukan", [
    `Penarikan dana outlet ${withdrawal.outlet.name} sebesar ${rupiah(withdrawal.amount)} sedang kami proses.`,
    `Biaya: ${rupiah(withdrawal.adminFee)}. Diterima: ${rupiah(withdrawal.netAmount)} ke ${bankLabel(withdrawal.bankAccount)} a.n. ${withdrawal.bankAccount.accountName}.`,
    "Estimasi 1-3 hari kerja.",
    "Kalau kamu TIDAK mengajukan penarikan ini, segera ganti password akun kamu dan hubungi kami.",
  ]);
  return toPublic(withdrawal);
};

const listFilter = (q: ListWithdrawalsQuery): Prisma.WithdrawalWhereInput => ({
  ...(q.status && { status: q.status }),
  ...((q.from || q.to) && {
    requestedAt: {
      ...(q.from && { gte: new Date(q.from) }),
      ...(q.to && { lt: new Date(q.to) }),
    },
  }),
});

export const listOutletWithdrawals = async (
  outletId: string,
  q: ListWithdrawalsQuery,
) => {
  const where = { outletId, ...listFilter(q) };
  const [items, total] = await repo.list(where, toSkipTake(q), "desc");
  return paginated(items.map(toPublic), total, q);
};

// ---------------------------------------------------------------------------
// Super admin: proses manual
// ---------------------------------------------------------------------------

// Antrean: yang paling lama diajukan tampil dulu.
export const listWithdrawals = async (q: ListWithdrawalsQuery) => {
  const [items, total] = await repo.list(listFilter(q), toSkipTake(q), "asc");
  return paginated(items.map(toAdmin), total, q);
};

type Action =
  | { type: "process" }
  | { type: "complete"; transferReference: string }
  | { type: "reject"; reason: string }
  | { type: "fail"; reason: string };

//   PENDING ──process──► PROCESSING ──complete──► COMPLETED
//      │                     │
//      └─reject─► REJECTED   └─fail─► FAILED      (keduanya: saldo dikembalikan)
// complete juga boleh langsung dari PENDING.
const RULES: Record<
  Action["type"],
  { from: WithdrawalStatus[]; to: WithdrawalStatus }
> = {
  process: { from: ["PENDING"], to: "PROCESSING" },
  complete: { from: ["PENDING", "PROCESSING"], to: "COMPLETED" },
  reject: { from: ["PENDING"], to: "REJECTED" },
  fail: { from: ["PROCESSING"], to: "FAILED" },
};

export const actOnWithdrawal = async (
  id: string,
  action: Action,
  meta: AuditMeta,
) => {
  const rule = RULES[action.type];
  const now = new Date();

  const withdrawal = await prisma.$transaction(async (tx) => {
    const found = await repo.findById(tx, id);
    if (!found) throw notFoundError();

    const { count } = await repo.transition(tx, id, rule.from, {
      status: rule.to,
      ...(action.type === "process" && { processedAt: now }),
      ...(action.type === "complete" && {
        completedAt: now,
        processedAt: found.processedAt ?? now,
        transferReference: action.transferReference,
      }),
      ...((action.type === "reject" || action.type === "fail") && {
        failureReason: action.reason,
      }),
    });
    if (count === 0) {
      throw new HttpError(
        409,
        "invalid_status",
        { status: [found.status] },
        `Cannot ${action.type} a ${found.status} withdrawal`,
      );
    }

    const ledger = {
      id,
      outletId: found.outletId,
      amount: found.amount,
      description: `Pengembalian penarikan: ${"reason" in action ? action.reason : ""}`,
    };
    if (action.type === "complete") await completeWithdrawalDebit(tx, id);
    if (action.type === "reject" || action.type === "fail")
      await reverseWithdrawal(tx, ledger);

    await writeAudit(tx, {
      ...meta,
      action: `withdrawal.${action.type}`,
      entity: "Withdrawal",
      entityId: id,
      businessId: found.outlet.business.id,
      outletId: found.outletId,
      oldValues: { status: found.status },
      newValues: {
        status: rule.to,
        ...(action.type === "complete" && {
          transferReference: action.transferReference,
        }),
      },
      ...("reason" in action && { description: action.reason }),
    });
    return (await repo.findById(tx, id))!;
  });

  const w = withdrawal;
  const head = `Penarikan dana outlet ${w.outlet.name} sebesar ${rupiah(w.amount)}`;
  if (action.type === "complete") {
    await notifyBusinessOwners(
      w.outlet.business.id,
      "Penarikan dana berhasil",
      [
        `${head} sudah ditransfer.`,
        `Diterima: ${rupiah(w.netAmount)} ke ${bankLabel(w.bankAccount)} a.n. ${w.bankAccount.accountName}.`,
        `No. referensi transfer: ${action.transferReference}`,
      ],
    );
  } else if (action.type === "reject" || action.type === "fail") {
    await notifyBusinessOwners(
      w.outlet.business.id,
      action.type === "reject"
        ? "Penarikan dana ditolak"
        : "Penarikan dana gagal",
      [
        `${head} ${action.type === "reject" ? "ditolak" : "gagal diproses"}.`,
        `Alasan: ${action.reason}`,
        "Saldo sudah dikembalikan ke saldo tersedia.",
      ],
    );
  }
  return toAdmin(withdrawal);
};
