import { prisma } from "../../config/prisma";
import { getActiveGateway, isCheckoutAvailable, type PaymentGateway } from "../../lib/payment-gateway";
import { gatewayUnavailable } from "../../lib/payment-gateway/errors";

// Siapa penerima uang order QR. Satu business = satu mitra, dipakai semua outlet-nya.
const findLiveMerchantId = async (businessId: string) =>
  (await prisma.pitiSubMerchant.findFirst({
    where: { businessId, status: "live" },
    orderBy: { createdAt: "asc" },
    select: { pitiMerchantId: true },
  }))?.pitiMerchantId ?? null;

// Gateway + merchant untuk checkout order BARU. merchantId null = dana masuk ke akun Qrave
// (Midtrans/DOKU). Gateway yang mewajibkan mitra tanpa mitra live → 503, tidak pernah
// diam-diam jatuh ke akun Qrave.
export const resolveOrderCheckout = async (
  businessId: string,
): Promise<{ gateway: PaymentGateway; merchantId: string | null }> => {
  const gateway = getActiveGateway("order");
  if (!gateway.requiresOrderMerchant) return { gateway, merchantId: null };
  const merchantId = await findLiveMerchantId(businessId);
  if (!merchantId) throw gatewayUnavailable();
  return { gateway, merchantId };
};

// Untuk frontend: tampilkan tombol "Bayar online" atau tidak.
export const isOrderPaymentAvailable = async (businessId: string) => {
  if (!isCheckoutAvailable("order")) return false;
  if (!getActiveGateway("order").requiresOrderMerchant) return true;
  return (await findLiveMerchantId(businessId)) !== null;
};
