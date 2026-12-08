-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "receiptPrintCount" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "OutletReceiptSetting" (
    "outletId" UUID NOT NULL,
    "header" TEXT,
    "footer" TEXT,
    "paperWidth" INTEGER NOT NULL DEFAULT 58,
    "taxId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OutletReceiptSetting_pkey" PRIMARY KEY ("outletId")
);

-- AddForeignKey
ALTER TABLE "OutletReceiptSetting" ADD CONSTRAINT "OutletReceiptSetting_outletId_fkey" FOREIGN KEY ("outletId") REFERENCES "Outlet"("id") ON DELETE CASCADE ON UPDATE CASCADE;
