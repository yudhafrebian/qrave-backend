-- AlterTable
ALTER TABLE "Subscription" ADD COLUMN     "lastReminderDays" INTEGER;

-- CreateIndex
CREATE INDEX "Subscription_status_currentPeriodEnd_idx" ON "Subscription"("status", "currentPeriodEnd");
