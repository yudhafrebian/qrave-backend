import { prisma } from "../../config/prisma";
import type { Prisma } from "../../generated/prisma/client";
import { writeAudit, type AuditMeta } from "../../lib/audit";
import { decrypt, encrypt, maskTail } from "../../lib/crypto";
import { HttpError, notFoundError } from "../../lib/errors";
import { notifyBusinessOwners } from "../../lib/notify";
import { paginated, toSkipTake } from "../../lib/pagination";
import { consumeOtp, verifyOtp } from "../otp/otp.service";
import type {
  ListBankAccountsQuery,
  UpsertBankAccountInput,
} from "./bank-account.schema";
import * as repo from "./bank-account.repository";

type OutletRef = { id: string; businessId: string };
type BankAccountRow = NonNullable<Awaited<ReturnType<typeof repo.findActive>>>;

// Nomor rekening TIDAK PERNAH dikirim utuh ke owner/manager.
export const toPublic = (a: BankAccountRow) => ({
  id: a.id,
  bankName: a.bankName,
  accountName: a.accountName,
  accountNumberMasked: maskTail(decrypt(a.accountNumber)),
  status: a.status,
  verifiedAt: a.verifiedAt,
  rejectionReason: a.rejectionReason,
  createdAt: a.createdAt,
});

export const withdrawalInProgress = () =>
  new HttpError(
    409,
    "withdrawal_in_progress",
    undefined,
    "Wait until the current withdrawal is finished",
  );

// ---------------------------------------------------------------------------
// Owner / manager
// ---------------------------------------------------------------------------

export const getBankAccount = async (outletId: string) => {
  const account = await repo.findLatest(outletId);
  return account ? toPublic(account) : null;
};

// Tambah / ganti rekening. Selalu membuat row baru (riwayat rekening tetap ada),
// rekening lama → INACTIVE, rekening baru menunggu verifikasi super admin.
export const upsertBankAccount = async (
  outlet: OutletRef,
  user: { id: string },
  input: UpsertBankAccountInput,
  meta: AuditMeta,
) => {
  const otpId = await verifyOtp(user.id, "BANK_ACCOUNT", input.otpCode);

  const account = await prisma.$transaction(async (tx) => {
    await repo.lockOutlet(tx, outlet.id);
    // Penarikan yang sedang berjalan memakai rekening lama → jangan diganti dulu.
    if (await repo.hasActiveWithdrawal(tx, outlet.id))
      throw withdrawalInProgress();
    await consumeOtp(tx, otpId);

    const old = await repo.findActive(tx, outlet.id);
    if (old) await repo.deactivate(tx, old.id);

    const created = await repo.create(tx, {
      outletId: outlet.id,
      bankName: input.bankName,
      accountName: input.accountName,
      accountNumber: encrypt(input.accountNumber),
    });
    await writeAudit(tx, {
      ...meta,
      action: old ? "bank-account.replace" : "bank-account.create",
      entity: "BankAccount",
      entityId: created.id,
      businessId: outlet.businessId,
      outletId: outlet.id,
      oldValues: old
        ? { id: old.id, bankName: old.bankName, status: old.status }
        : undefined,
      newValues: {
        bankName: created.bankName,
        accountName: created.accountName,
        accountNumberMasked: maskTail(input.accountNumber),
      },
    });
    return created;
  });

  const outletName = await repo.findOutletName(outlet.id);
  await notifyBusinessOwners(outlet.businessId, "Rekening pencairan diubah", [
    `Rekening pencairan outlet ${outletName} diubah menjadi ${account.bankName} ${maskTail(input.accountNumber)} a.n. ${account.accountName}.`,
    "Rekening sedang diverifikasi tim kami. Penarikan dana bisa dilakukan setelah rekening terverifikasi.",
    "Kalau kamu TIDAK melakukan perubahan ini, segera ganti password akun kamu dan hubungi kami.",
  ]);
  return toPublic(account);
};

// ---------------------------------------------------------------------------
// Super admin: verifikasi manual
// ---------------------------------------------------------------------------

type AdminRow = NonNullable<Awaited<ReturnType<typeof repo.findWithOutlet>>>;

// Super admin melihat nomor lengkap (untuk dicek & ditransfer).
const toAdmin = ({ accountNumber, ...a }: AdminRow) => ({
  ...a,
  accountNumber: decrypt(accountNumber),
});

export const listBankAccounts = async (q: ListBankAccountsQuery) => {
  const where: Prisma.BankAccountWhereInput = q.status
    ? { status: q.status }
    : {};
  const [items, total] = await repo.list(where, toSkipTake(q));
  return paginated(items.map(toAdmin), total, q);
};

export const reviewBankAccount = async (
  id: string,
  decision: { verify: true } | { verify: false; reason: string },
  meta: AuditMeta,
) => {
  const account = await prisma.$transaction(async (tx) => {
    const found = await repo.findWithOutlet(tx, id);
    if (!found) throw notFoundError();
    const { count } = await repo.review(
      tx,
      id,
      decision.verify
        ? { status: "VERIFIED", verifiedAt: new Date() }
        : { status: "REJECTED", rejectionReason: decision.reason },
    );
    if (count === 0) {
      throw new HttpError(
        409,
        "invalid_status",
        { status: [found.status] },
        "Bank account is not waiting for verification",
      );
    }
    await writeAudit(tx, {
      ...meta,
      action: decision.verify ? "bank-account.verify" : "bank-account.reject",
      entity: "BankAccount",
      entityId: id,
      businessId: found.outlet.business.id,
      outletId: found.outlet.id,
      oldValues: { status: found.status },
      newValues: { status: decision.verify ? "VERIFIED" : "REJECTED" },
      ...(!decision.verify && { description: decision.reason }),
    });
    return (await repo.findWithOutlet(tx, id))!;
  });

  const label = `${account.bankName} ${maskTail(decrypt(account.accountNumber))}`;
  await notifyBusinessOwners(
    account.outlet.business.id,
    decision.verify
      ? "Rekening pencairan terverifikasi"
      : "Rekening pencairan ditolak",
    decision.verify
      ? [
          `Rekening ${label} untuk outlet ${account.outlet.name} sudah terverifikasi. Kamu sekarang bisa menarik dana.`,
        ]
      : [
          `Rekening ${label} untuk outlet ${account.outlet.name} tidak bisa diverifikasi.`,
          `Alasan: ${decision.verify ? "" : decision.reason}`,
          "Silakan masukkan ulang data rekening yang benar.",
        ],
  );
  return toAdmin(account);
};
