-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "refundReference" TEXT,
ADD COLUMN     "refundRequiredAt" TIMESTAMP(3),
ADD COLUMN     "refundedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_action_createdAt_idx" ON "AuditLog"("action", "createdAt");

-- CreateIndex
CREATE INDEX "Payment_refundRequiredAt_refundedAt_idx" ON "Payment"("refundRequiredAt", "refundedAt");

-- Data lama: kasus "perlu refund" sebelumnya hanya ditandai di notes.
UPDATE "Payment"
SET "refundRequiredAt" = "updatedAt"
WHERE "notes" LIKE 'NEEDS_REFUND%' AND "refundRequiredAt" IS NULL;
