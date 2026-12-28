-- Merchant penerima dana di gateway (mis. sub-merchant Piti). NULL = dana masuk ke akun Qrave.
ALTER TABLE "Payment" ADD COLUMN "gatewayMerchantId" TEXT;
