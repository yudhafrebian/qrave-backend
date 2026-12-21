CREATE TABLE "PitiSubMerchant" (
    "id" UUID NOT NULL,
    "businessId" UUID NOT NULL,
    "createdById" UUID NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "pitiMerchantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "verificationStatus" TEXT,
    "agreementStatus" TEXT,
    "verificationNote" TEXT,
    "consentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PitiSubMerchant_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PitiSubMerchant_pitiMerchantId_key" ON "PitiSubMerchant"("pitiMerchantId");
CREATE UNIQUE INDEX "PitiSubMerchant_businessId_idempotencyKey_key" ON "PitiSubMerchant"("businessId", "idempotencyKey");
CREATE INDEX "PitiSubMerchant_businessId_name_idx" ON "PitiSubMerchant"("businessId", "name");
CREATE INDEX "PitiSubMerchant_businessId_createdAt_idx" ON "PitiSubMerchant"("businessId", "createdAt");
CREATE INDEX "PitiSubMerchant_createdById_createdAt_idx" ON "PitiSubMerchant"("createdById", "createdAt");

ALTER TABLE "PitiSubMerchant" ADD CONSTRAINT "PitiSubMerchant_businessId_fkey"
  FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PitiSubMerchant" ADD CONSTRAINT "PitiSubMerchant_createdById_fkey"
  FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
