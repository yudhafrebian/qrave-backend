-- CreateIndex
CREATE INDEX "Payment_outletId_status_paidAt_idx" ON "Payment"("outletId", "status", "paidAt");
