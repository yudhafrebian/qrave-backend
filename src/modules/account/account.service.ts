import { env } from "../../config/env";
import { prisma } from "../../config/prisma";
import { writeAudit, type AuditMeta } from "../../lib/audit";
import { renderTemplate } from "../../lib/email-templates";
import { HttpError } from "../../lib/errors";
import { logger } from "../../lib/logger";
import { trySendMail } from "../../lib/mailer";
import { Role } from "../../generated/prisma/enums";
import { disconnectUser } from "../../realtime/socket";
import { consumeOtp, verifyOtp } from "../otp/otp.service";
import * as repo from "./account.repository";

// Hapus akun (UU PDP).
// 1. User meminta (OTP email) → sesi dicabut, akun tidak bisa dipakai, terjadwal +30 hari.
// 2. Login lagi sebelum tanggal itu → penghapusan dibatalkan.
// 3. Job menganonimkan akun saat jatuh tempo. Transaksi (order, pembayaran, saldo, audit)
//    tetap disimpan karena kewajiban pembukuan, tapi tidak lagi menunjuk ke orangnya.

export const ACCOUNT_DELETION_GRACE_DAYS = 30;
// Data pribadi pendukung (nama pelanggan di order, IP & user agent) dibersihkan setelah ini.
export const PERSONAL_DATA_RETENTION_DAYS = 365;

const DAY_MS = 24 * 60 * 60 * 1000;
const JOB_BATCH = 100;

const formatDate = (d: Date) =>
  d.toLocaleDateString("id-ID", { timeZone: "Asia/Jakarta", day: "numeric", month: "long", year: "numeric" });

const sendNotice = (to: string, name: string, title: string, lines: string[]) =>
  trySendMail({
    to,
    subject: `${title} - ${env.APP_NAME}`,
    ...renderTemplate("notification", { name, title, lines }),
  });

type Requester = { id: string; email: string; name: string; role: Role };

export const requestAccountDeletion = async (user: Requester, otpCode: string, meta: AuditMeta) => {
  if (user.role === Role.SUPER_ADMIN) {
    throw new HttpError(403, "cannot_delete_super_admin", undefined, "Super admin accounts cannot be deleted");
  }
  const owned = await repo.findOwnedOpenBusinesses(prisma, user.id);
  if (owned.length > 0) {
    throw new HttpError(
      409,
      "account_has_business",
      { businesses: owned },
      "Close the businesses you own before deleting your account",
    );
  }
  // Di luar transaction: salah tebak tetap tercatat.
  const otpId = await verifyOtp(user.id, "ACCOUNT_DELETION", otpCode);

  const now = new Date();
  const scheduledAt = new Date(now.getTime() + ACCOUNT_DELETION_GRACE_DAYS * DAY_MS);
  const result = await prisma.$transaction(async (tx) => {
    // Cek ulang di dalam transaction (business bisa dibuat di request paralel).
    if ((await repo.findOwnedOpenBusinesses(tx, user.id)).length > 0) {
      throw new HttpError(409, "account_has_business", undefined, "Close the businesses you own before deleting your account");
    }
    await consumeOtp(tx, otpId);
    const result = await repo.scheduleDeletion(tx, user.id, now, scheduledAt);
    await repo.revokeRefreshTokens(tx, user.id);
    await writeAudit(tx, {
      ...meta,
      action: "user.deletion-request",
      entity: "User",
      entityId: user.id,
      newValues: { deletionScheduledAt: scheduledAt },
    });
    return result;
  });

  disconnectUser(user.id);
  await sendNotice(user.email, user.name, "Penghapusan akun dijadwalkan", [
    `Akun kamu akan dihapus permanen pada ${formatDate(scheduledAt)}.`,
    "Sampai tanggal itu akun tidak bisa dipakai. Untuk membatalkan, cukup login kembali sebelum tanggal tersebut.",
    "Kalau kamu tidak meminta ini, segera login dan ganti password.",
  ]);
  return result;
};

// Dipanggil saat login berhasil (password / Google). Tidak ada penghapusan terjadwal → no-op.
export const cancelPendingDeletion = async (
  user: { id: string; email: string; name: string; deletionScheduledAt: Date | null },
  meta: AuditMeta,
) => {
  if (!user.deletionScheduledAt) return false;
  const cancelled = await prisma.$transaction(async (tx) => {
    const { count } = await repo.cancelDeletion(tx, user.id);
    if (count === 0) return false;
    await writeAudit(tx, {
      ...meta,
      userId: user.id,
      action: "user.deletion-cancel",
      entity: "User",
      entityId: user.id,
      oldValues: { deletionScheduledAt: user.deletionScheduledAt },
    });
    return true;
  });
  if (cancelled) {
    await sendNotice(user.email, user.name, "Penghapusan akun dibatalkan", [
      "Kamu login kembali, jadi penghapusan akun dibatalkan dan akun bisa dipakai seperti biasa.",
      "Kalau bukan kamu yang login, segera ganti password.",
    ]);
  }
  return cancelled;
};

// Job: anonimkan akun yang masa tunggunya habis.
export const runAccountDeletions = async (now = new Date()) => {
  let deleted = 0;
  let skipped = 0;
  for (const { id } of await repo.findDueDeletions(now, JOB_BATCH)) {
    try {
      const done = await prisma.$transaction(async (tx) => {
        const user = await repo.lockUserForDeletion(tx, id);
        if (!user || user.deletedAt || !user.deletionScheduledAt || user.deletionScheduledAt > now) return null;
        // Tidak seharusnya terjadi (tidak bisa login selama masa tunggu), tapi jangan
        // sampai business kehilangan pemiliknya tanpa ditutup.
        if ((await repo.findOwnedOpenBusinesses(tx, id)).length > 0) {
          logger.warn({ userId: id }, "account: penghapusan ditunda, user masih OWNER business aktif");
          return "skipped" as const;
        }
        await repo.anonymizeUser(tx, user, now);
        await writeAudit(tx, {
          actorType: "SYSTEM",
          action: "user.delete",
          entity: "User",
          entityId: id,
          description: "Akun dianonimkan setelah masa tunggu penghapusan",
        });
        return user;
      });
      if (done === "skipped") skipped++;
      else if (done) {
        deleted++;
        await sendNotice(done.email, done.name, "Akun kamu sudah dihapus", [
          "Data pribadi akun kamu sudah dihapus sesuai permintaan.",
          "Riwayat transaksi usaha tempat kamu bekerja tetap disimpan tanpa identitas kamu, sesuai kewajiban pembukuan.",
        ]);
      }
    } catch (err) {
      logger.error({ err, userId: id }, "account: gagal menghapus akun");
    }
  }
  return { deleted, skipped };
};

// Job: bersihkan data pribadi pendukung yang sudah melewati masa simpan.
export const purgeExpiredPersonalData = async (now = new Date()) => {
  const before = new Date(now.getTime() - PERSONAL_DATA_RETENTION_DAYS * DAY_MS);
  const tokenCutoff = new Date(now.getTime() - ACCOUNT_DELETION_GRACE_DAYS * DAY_MS);
  return {
    customerNames: await repo.clearOldCustomerNames(before),
    auditNetworkInfo: await repo.clearOldAuditNetworkInfo(before),
    refreshTokens: await repo.deleteOldRefreshTokens(tokenCutoff),
  };
};
