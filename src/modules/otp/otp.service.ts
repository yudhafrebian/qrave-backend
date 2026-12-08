import { env } from "../../config/env";
import type { Prisma } from "../../generated/prisma/client";
import type { OtpPurpose } from "../../generated/prisma/enums";
import { generateOtpCode, hashOtpCode, safeEqualHex } from "../../lib/crypto";
import { renderTemplate } from "../../lib/email-templates";
import { HttpError } from "../../lib/errors";
import { sendMail } from "../../lib/mailer";
import * as repo from "./otp.repository";

export const OTP_TTL_MINUTES = 10;
export const OTP_MAX_ATTEMPTS = 5;
const RESEND_COOLDOWN_MS = 60 * 1000;

const PURPOSE_LABEL: Record<OtpPurpose, string> = {
  WITHDRAWAL: "penarikan dana",
  BANK_ACCOUNT: "mengubah rekening pencairan",
  ACCOUNT_DELETION: "menghapus akun",
  BUSINESS_CLOSE: "menutup usaha",
};

const scope = (userId: string, purpose: OtpPurpose) => `${userId}:${purpose}`;

const otpInvalid = (
  reason: "invalid" | "expired",
  remainingAttempts?: number,
) =>
  new HttpError(
    400,
    "otp_invalid",
    {
      otpCode: [reason],
      ...(remainingAttempts !== undefined && { remainingAttempts }),
    },
    reason === "expired"
      ? "Code has expired or was already used, please request a new one"
      : "Invalid code",
  );

// POST /auth/otp → kirim kode 6 digit ke email user.
export const requestOtp = async (
  user: { id: string; email: string; name: string },
  purpose: OtpPurpose,
) => {
  const last = await repo.findLatest(user.id, purpose);
  if (last && Date.now() - last.createdAt.getTime() < RESEND_COOLDOWN_MS) {
    throw new HttpError(
      429,
      "too_many_requests",
      undefined,
      "Please wait a minute before requesting a new code",
    );
  }

  const code = generateOtpCode();
  await repo.replaceCode({
    userId: user.id,
    purpose,
    codeHash: hashOtpCode(scope(user.id, purpose), code),
    expiresAt: new Date(Date.now() + OTP_TTL_MINUTES * 60 * 1000),
  });

  // Gagal kirim = error (user perlu tahu kodenya tidak terkirim).
  await sendMail({
    to: user.email,
    subject: `Kode ${PURPOSE_LABEL[purpose]}: ${code} - ${env.APP_NAME}`,
    ...renderTemplate("otp-code", {
      name: user.name,
      code,
      purposeLabel: PURPOSE_LABEL[purpose],
      expiresInMinutes: OTP_TTL_MINUTES,
    }),
  });
};

// Langkah 1 (DI LUAR transaction aksi): cek kode. Salah tebak tetap tercatat
// walau aksi gagal. Return id kode untuk `consumeOtp`.
export const verifyOtp = async (
  userId: string,
  purpose: OtpPurpose,
  code: string,
) => {
  const otp = await repo.findLatest(userId, purpose);
  if (!otp || otp.usedAt || otp.expiresAt < new Date())
    throw otpInvalid("expired");

  if (!safeEqualHex(otp.codeHash, hashOtpCode(scope(userId, purpose), code))) {
    const attempts = await repo.recordFailedAttempt(otp.id, OTP_MAX_ATTEMPTS);
    const remaining = Math.max(0, OTP_MAX_ATTEMPTS - attempts);
    throw remaining === 0
      ? otpInvalid("expired")
      : otpInvalid("invalid", remaining);
  }
  return otp.id;
};

// Langkah 2 (DI DALAM transaction aksi): tandai terpakai.
// Aksi rollback → kode masih bisa dipakai lagi. Dua request paralel → hanya satu yang lolos.
export const consumeOtp = async (
  tx: Prisma.TransactionClient,
  otpId: string,
) => {
  const { count } = await repo.markUsed(tx, otpId);
  if (count === 0) throw otpInvalid("expired");
};
