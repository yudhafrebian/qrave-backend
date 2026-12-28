import type { IncomingHttpHeaders } from "node:http";
import type { PaymentMethod } from "../../generated/prisma/enums";
import type { Money } from "../money";

// "Bahasa Qrave" untuk payment gateway. Service (billing, payment, webhook)
// hanya memakai tipe di file ini, tidak pernah istilah khas Midtrans/DOKU.

export type GatewayStatus =
  | "PENDING"
  | "PAID"
  | "FAILED"
  | "EXPIRED"
  | "REFUNDED";

export type GatewayTransaction = {
  status: GatewayStatus;
  grossAmount: string;
  transactionId: string | null; // id transaksi di gateway → kolom providerReference
  method: PaymentMethod | null; // null = gateway tidak memberi tahu
};

export type CheckoutInput = {
  reference: string; // lihat reference.ts, mis. "PAY-<paymentId>"
  amount: Money;
  itemName: string;
  startAt: Date;
  expiryMinutes: number;
  merchantId?: string | null; // merchant penerima dana; kosong = akun Qrave sendiri
};

export type CheckoutResult = {
  token: string | null; // token popup (Snap). null bila gateway hanya punya URL.
  url: string; // halaman bayar
};

export type WebhookRequest = {
  headers: IncomingHttpHeaders;
  body: unknown;
  rawBody?: Buffer; // body mentah: DOKU menandatangani digest dari byte aslinya
  path: string; // path URL webhook tanpa query, mis. /api/v1/webhooks/doku
};

export interface PaymentGateway {
  // Disimpan di kolom `provider`, juga nama di URL webhook (/webhooks/<name>).
  readonly name: string;
  isConfigured(): boolean;
  // true = pembayaran order wajib atas nama merchant milik restoran, bukan akun Qrave.
  readonly requiresOrderMerchant?: boolean;

  createCheckout(input: CheckoutInput): Promise<CheckoutResult>;
  // null = transaksi belum ada di gateway (pembeli belum memilih metode bayar).
  // merchantId harus sama dengan saat checkout dibuat.
  getStatus(reference: string, merchantId?: string | null): Promise<GatewayTransaction | null>;
  // Batalkan transaksi yang masih pending. Tidak ada transaksi → diam saja.
  cancel(reference: string): Promise<void>;

  // Validasi body + verifikasi signature webhook → reference transaksinya.
  // Body tidak valid → 400, signature salah → 401.
  // Status TIDAK diambil dari body: service memanggil getStatus().
  // Boleh async bila reference harus diambil dari gateway (mis. event refund Piti).
  parseNotification(req: WebhookRequest): string | Promise<string>;
}
