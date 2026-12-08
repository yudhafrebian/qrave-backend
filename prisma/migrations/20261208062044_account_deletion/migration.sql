-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "OtpPurpose" ADD VALUE 'ACCOUNT_DELETION';
ALTER TYPE "OtpPurpose" ADD VALUE 'BUSINESS_CLOSE';

-- AlterTable
ALTER TABLE "Business" ADD COLUMN     "closedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "deletedAt" TIMESTAMP(3),
ADD COLUMN     "deletionRequestedAt" TIMESTAMP(3),
ADD COLUMN     "deletionScheduledAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "User_deletionScheduledAt_idx" ON "User"("deletionScheduledAt");

-- Business yang ditutup selalu nonaktif.
ALTER TABLE "Business" ADD CONSTRAINT "Business_closed_inactive_check" CHECK ("closedAt" IS NULL OR "active" = false);
