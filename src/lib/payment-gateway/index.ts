import { env } from "../../config/env";
import { dokuGateway } from "./doku";
import { gatewayUnavailable } from "./errors";
import { fakeGateway } from "./fake";
import { midtransGateway } from "./midtrans";
import { pitiGateway } from "./piti";
import type { PaymentGateway } from "./types";

export * from "./reference";
export type * from "./types";

// Semua gateway yang dikenal Qrave. Gateway baru (mis. DOKU) cukup didaftarkan di sini.
const gateways: Record<string, PaymentGateway> = {
  [midtransGateway.name]: midtransGateway,
  [dokuGateway.name]: dokuGateway,
  [pitiGateway.name]: pitiGateway,
  [fakeGateway.name]: fakeGateway, // hanya aktif saat LOAD_TEST=true
};

// Gateway untuk transaksi yang sudah ada: pakai nama di kolom `provider` / URL webhook.
// Jadi setelah pindah gateway, transaksi lama tetap dicek ke gateway lamanya.
export const getGateway = (name: string): PaymentGateway => {
  const gateway = gateways[name];
  if (!gateway || !gateway.isConfigured()) throw gatewayUnavailable();
  return gateway;
};

export type CheckoutKind = "subscription" | "order";

// Nama gateway untuk checkout BARU per jenis pembayaran. null = dimatikan ("none").
// Dibaca saat dipanggil (bukan saat start) supaya mengikuti env terbaru.
const activeGatewayName = (kind: CheckoutKind): string | null => {
  if (env.LOAD_TEST) return fakeGateway.name;
  const name =
    (kind === "subscription" ? env.PAYMENT_GATEWAY_SUBSCRIPTION : env.PAYMENT_GATEWAY_ORDER) ??
    env.PAYMENT_GATEWAY;
  return name === "none" ? null : name;
};

// Gateway untuk checkout BARU. Dimatikan / belum dikonfigurasi → 503.
export const getActiveGateway = (kind: CheckoutKind): PaymentGateway => {
  const name = activeGatewayName(kind);
  if (!name) throw gatewayUnavailable();
  return getGateway(name);
};

// Untuk memberi tahu frontend apakah tombol bayar online perlu ditampilkan.
export const isCheckoutAvailable = (kind: CheckoutKind) => {
  const name = activeGatewayName(kind);
  return !!name && !!gateways[name]?.isConfigured();
};
