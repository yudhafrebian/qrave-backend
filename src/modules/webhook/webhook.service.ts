import z from "zod";
import { logger } from "../../lib/logger";
import {
  getGateway,
  parseGatewayReference,
  type WebhookRequest,
} from "../../lib/payment-gateway";
import { applyGatewayResult } from "../billing/billing.service";
import { applyOrderGatewayResult, getOrderPaymentMerchantId } from "../payment/payment.service";
import { applyWebhook as applyPitiSubMerchantWebhook } from "../piti-sub-merchant/piti-sub-merchant.service";

const uuidSchema = z.uuid();

// Return tanpa error = 200 → gateway berhenti mengirim ulang.
// Error 5xx → gateway mengirim ulang nanti.
export const handleNotification = async (
  gatewayName: string,
  req: WebhookRequest,
) => {
  const gateway = getGateway(gatewayName);
  const reference = await gateway.parseNotification(req); // 400 / 401

  // Piti merchant.* event sudah diverifikasi signature-nya oleh adapter.
  if (gateway.name === "piti" && reference.startsWith("event:merchant.")) {
    await applyPitiSubMerchantWebhook(req.body);
    return;
  }

  const target = parseGatewayReference(reference);
  if (!target || !uuidSchema.safeParse(target.id).success) {
    // Mis. tombol "test notification" di dashboard gateway.
    logger.warn(
      { gateway: gateway.name, reference },
      "webhook: reference tidak dikenal",
    );
    return;
  }

  // Jangan percaya isi body: ambil status asli dari gateway.
  // Merchant diambil dari payment yang kita simpan, bukan dari body.
  const merchantId = target.kind === "order" ? await getOrderPaymentMerchantId(target.id) : null;
  const gw = await gateway.getStatus(reference, merchantId);
  if (!gw) {
    logger.warn(
      { gateway: gateway.name, reference },
      "webhook: transaksi tidak ditemukan di gateway",
    );
    return;
  }

  switch (target.kind) {
    case "subscription":
      await applyGatewayResult(target.id, gw);
      break;
    case "order":
      await applyOrderGatewayResult(target.id, gw);
      break;
  }
};
