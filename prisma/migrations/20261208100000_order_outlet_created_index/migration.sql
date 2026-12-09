-- Daftar order kasir tanpa filter status (urut createdAt terbaru).
CREATE INDEX "Order_outletId_createdAt_idx" ON "Order"("outletId", "createdAt");
