-- CreateEnum
CREATE TYPE "OtpPurpose" AS ENUM ('WITHDRAWAL', 'BANK_ACCOUNT');

-- AlterTable
ALTER TABLE "BankAccount" ADD COLUMN     "rejectionReason" TEXT,
ADD COLUMN     "verifiedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Withdrawal" ADD COLUMN     "requestedById" UUID,
ADD COLUMN     "transferReference" TEXT;

-- CreateTable
CREATE TABLE "OneTimeCode" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "purpose" "OtpPurpose" NOT NULL,
    "codeHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OneTimeCode_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OneTimeCode_userId_purpose_createdAt_idx" ON "OneTimeCode"("userId", "purpose", "createdAt");

-- CreateIndex
CREATE INDEX "Withdrawal_status_createdAt_idx" ON "Withdrawal"("status", "createdAt");

-- CreateIndex
CREATE INDEX "Withdrawal_requestedById_idx" ON "Withdrawal"("requestedById");

-- AddForeignKey
ALTER TABLE "Withdrawal" ADD CONSTRAINT "Withdrawal_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OneTimeCode" ADD CONSTRAINT "OneTimeCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 1 rekening aktif (menunggu verifikasi / terverifikasi) per outlet.
CREATE UNIQUE INDEX "BankAccount_outletId_active_key"
  ON "BankAccount"("outletId") WHERE "status" IN ('PENDING_VERIFICATION', 'VERIFIED');

-- 1 penarikan berjalan per outlet.
CREATE UNIQUE INDEX "Withdrawal_outletId_active_key"
  ON "Withdrawal"("outletId") WHERE "status" IN ('PENDING', 'PROCESSING');