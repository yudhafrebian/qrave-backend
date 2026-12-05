-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "refundedAmount" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "OrderItem" ADD COLUMN     "cashRefundId" UUID,
ADD COLUMN     "unavailableAt" TIMESTAMP(3),
ADD COLUMN     "voidedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "OutletProduct" ADD COLUMN     "soldOutDate" DATE;

-- CreateTable
CREATE TABLE "CashRefund" (
    "id" UUID NOT NULL,
    "outletId" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CashRefund_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CashRefund_outletId_createdAt_idx" ON "CashRefund"("outletId", "createdAt");

-- CreateIndex
CREATE INDEX "CashRefund_orderId_idx" ON "CashRefund"("orderId");

-- CreateIndex
CREATE INDEX "CashRefund_createdById_idx" ON "CashRefund"("createdById");

-- CreateIndex
CREATE INDEX "OrderItem_cashRefundId_idx" ON "OrderItem"("cashRefundId");

-- AddForeignKey
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_cashRefundId_fkey" FOREIGN KEY ("cashRefundId") REFERENCES "CashRefund"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CashRefund" ADD CONSTRAINT "CashRefund_outletId_fkey" FOREIGN KEY ("outletId") REFERENCES "Outlet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CashRefund" ADD CONSTRAINT "CashRefund_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CashRefund" ADD CONSTRAINT "CashRefund_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
