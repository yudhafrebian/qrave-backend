import { prisma } from "../../config/prisma";
import type { Prisma } from "../../generated/prisma/client";

type Tx = Prisma.TransactionClient;

// Business yang masih dimiliki user (OWNER) dan belum ditutup. Harus ditutup dulu
// sebelum akun boleh dihapus.
export const findOwnedOpenBusinesses = (db: Tx | typeof prisma, userId: string) =>
  db.business.findMany({
    where: { closedAt: null, members: { some: { userId, role: "OWNER" } } },
    select: { id: true, name: true, active: true },
    orderBy: { createdAt: "asc" },
  });

export const scheduleDeletion = (tx: Tx, userId: string, requestedAt: Date, scheduledAt: Date) =>
  tx.user.update({
    where: { id: userId },
    data: { deletionRequestedAt: requestedAt, deletionScheduledAt: scheduledAt },
    select: { deletionRequestedAt: true, deletionScheduledAt: true },
  });

// Guard di `where`: dua login paralel → hanya satu yang membatalkan (count 1).
export const cancelDeletion = (tx: Tx, userId: string) =>
  tx.user.updateMany({
    where: { id: userId, deletionScheduledAt: { not: null }, deletedAt: null },
    data: { deletionRequestedAt: null, deletionScheduledAt: null },
  });

export const revokeRefreshTokens = (tx: Tx, userId: string) =>
  tx.refreshToken.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });

export const findDueDeletions = (now: Date, take: number) =>
  prisma.user.findMany({
    where: { deletionScheduledAt: { lte: now }, deletedAt: null },
    select: { id: true },
    orderBy: { deletionScheduledAt: "asc" },
    take,
  });

// Kunci baris user lalu baca ulang (job paralel / login yang membatalkan).
export const lockUserForDeletion = async (tx: Tx, userId: string) => {
  await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId}::uuid FOR UPDATE`;
  return tx.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, name: true, deletionScheduledAt: true, deletedAt: true },
  });
};

// Anonimkan: baris User tetap ada (order, pembayaran, audit menunjuk ke sini),
// tapi tidak ada lagi data yang menunjuk ke orangnya.
export const anonymizeUser = async (tx: Tx, user: { id: string; email: string }, at: Date) => {
  await tx.user.update({
    where: { id: user.id },
    data: {
      email: `deleted-${user.id}@deleted.invalid`,
      name: "Pengguna dihapus",
      avatarUrl: null,
      passwordHash: null,
      emailVerifiedAt: null,
      active: false,
      deletedAt: at,
      deletionScheduledAt: null,
    },
  });
  await tx.refreshToken.deleteMany({ where: { userId: user.id } });
  await tx.oAuthAccount.deleteMany({ where: { userId: user.id } });
  await tx.verificationToken.deleteMany({ where: { userId: user.id } });
  await tx.oneTimeCode.deleteMany({ where: { userId: user.id } });
  await tx.businessMember.deleteMany({ where: { userId: user.id } });
  await tx.outletMember.deleteMany({ where: { userId: user.id } });

  // Jejak di audit log: IP/user agent dihapus, email di snapshot JSON diganti.
  await tx.auditLog.updateMany({
    where: { userId: user.id },
    data: { ipAddress: null, userAgent: null },
  });
  const pattern = `%${user.email}%`;
  await tx.$executeRaw`
    UPDATE "AuditLog"
    SET "oldValues" = CASE WHEN "oldValues"::text LIKE ${pattern}
                           THEN replace("oldValues"::text, ${user.email}, '[dihapus]')::jsonb
                           ELSE "oldValues" END,
        "newValues" = CASE WHEN "newValues"::text LIKE ${pattern}
                           THEN replace("newValues"::text, ${user.email}, '[dihapus]')::jsonb
                           ELSE "newValues" END
    WHERE "oldValues"::text LIKE ${pattern} OR "newValues"::text LIKE ${pattern}`;
};

// ---------------------------------------------------------------------------
// Retensi data pribadi
// ---------------------------------------------------------------------------

export const clearOldCustomerNames = async (before: Date) =>
  (
    await prisma.order.updateMany({
      where: { createdAt: { lt: before }, customerName: { not: null } },
      data: { customerName: null },
    })
  ).count;

export const clearOldAuditNetworkInfo = async (before: Date) =>
  (
    await prisma.auditLog.updateMany({
      where: {
        createdAt: { lt: before },
        OR: [{ ipAddress: { not: null } }, { userAgent: { not: null } }],
      },
      data: { ipAddress: null, userAgent: null },
    })
  ).count;

// Refresh token yang sudah lama kedaluwarsa/dicabut menyimpan IP & user agent.
export const deleteOldRefreshTokens = async (before: Date) =>
  (
    await prisma.refreshToken.deleteMany({
      where: { OR: [{ expiresAt: { lt: before } }, { revokedAt: { lt: before } }] },
    })
  ).count;
