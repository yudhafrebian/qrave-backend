import { env } from "../../config/env";
import { dokuGateway } from "./doku";
import { gatewayUnavailable } from "./errors";
import { fakeGateway } from "./fake";
import { midtransGateway } from "./midtrans";
import type { PaymentGateway } from "./types";

export * from "./reference";
export type * from "./types";

// Semua gateway yang dikenal Qrave. Gateway baru (mis. DOKU) cukup didaftarkan di sini.
const gateways: Record<string, PaymentGateway> = {
  [midtransGateway.name]: midtransGateway,
  [dokuGateway.name]: dokuGateway,
  [fakeGateway.name]: fakeGateway, // hanya aktif saat LOAD_TEST=true
};

// Gateway untuk transaksi yang sudah ada: pakai nama di kolom `provider` / URL webhook.
// Jadi setelah pindah gateway, transaksi lama tetap dicek ke gateway lamanya.
export const getGateway = (name: string): PaymentGateway => {
  const gateway = gateways[name];
  if (!gateway || !gateway.isConfigured()) throw gatewayUnavailable();
  return gateway;
};

// Gateway untuk checkout BARU (env PAYMENT_GATEWAY).
export const getActiveGateway = () =>
  getGateway(env.LOAD_TEST ? fakeGateway.name : env.PAYMENT_GATEWAY);
