import { prisma } from "../../config/prisma";
import type { Prisma } from "../../generated/prisma/client";
import type { OtpPurpose } from "../../generated/prisma/enums";

type Tx = Prisma.TransactionClient;

export const findLatest = (userId: string, purpose: OtpPurpose) =>
  prisma.oneTimeCode.findFirst({
    where: { userId, purpose },
    orderBy: { createdAt: "desc" },
  });

// Kode baru → kode lama untuk tujuan yang sama hangus.
export const replaceCode = (data: {
  userId: string;
  purpose: OtpPurpose;
  codeHash: string;
  expiresAt: Date;
}) =>
  prisma.$transaction([
    prisma.oneTimeCode.updateMany({
      where: { userId: data.userId, purpose: data.purpose, usedAt: null },
      data: { usedAt: new Date() },
    }),
    prisma.oneTimeCode.create({ data }),
  ]);

// Salah tebak: tambah attempts; sudah mencapai batas → hanguskan.
export const recordFailedAttempt = (id: string, maxAttempts: number) =>
  prisma.$transaction(async (tx) => {
    const otp = await tx.oneTimeCode.update({
      where: { id },
      data: { attempts: { increment: 1 } },
    });
    if (otp.attempts >= maxAttempts) {
      await tx.oneTimeCode.update({
        where: { id },
        data: { usedAt: new Date() },
      });
    }
    return otp.attempts;
  });

// Dipanggil DI DALAM transaction aksi: aksi gagal → kode tidak jadi terpakai.
export const markUsed = (tx: Tx, id: string) =>
  tx.oneTimeCode.updateMany({
    where: { id, usedAt: null },
    data: { usedAt: new Date() },
  });
