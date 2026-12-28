import { createHmac, timingSafeEqual } from "node:crypto";
import z from "zod";
import { env } from "../../config/env";
import type { PaymentMethod } from "../../generated/prisma/enums";
import { HttpError } from "../errors";
import { logger } from "../logger";
import { gatewayError, gatewayUnavailable } from "./errors";
import type {
  CheckoutInput,
  GatewayStatus,
  GatewayTransaction,
  PaymentGateway,
  WebhookRequest,
} from "./types";

// Piti by Layerbeat (https://docs.piti.id) via fetch, tanpa SDK.
// Auth: Bearer secret key (lbp_test_… / lbp_live_…); mode test/live ditentukan key-nya,
// base URL sama. Semua istilah khas Piti (pay_…, evt_…, method any, LayerbeatPay-Signature)
// berhenti di file ini.

const NAME = "piti";
const BASE_URL = "https://pay.piti.id";
// Toleransi umur signature webhook (dokumentasi Piti: tolak bila selisih > 5 menit).
const SIGNATURE_TOLERANCE_SECONDS = 300;
const REQUEST_TIMEOUT_MS = 15_000;

const secretKey = () => {
  if (!env.PITI_SECRET_KEY) throw gatewayUnavailable();
  return env.PITI_SECRET_KEY;
};

const call = async (
  method: "GET" | "POST",
  path: string,
  opts: { body?: unknown; idempotencyKey?: string; merchantId?: string | null } = {},
) => {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${secretKey()}`,
      Accept: "application/json",
      ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(opts.idempotencyKey ? { "Idempotency-Key": opts.idempotencyKey } : {}),
      // Bertindak atas nama sub-merchant: payment & dananya milik merchant itu.
      ...(opts.merchantId ? { "Piti-Merchant": opts.merchantId } : {}),
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const data = (await res.json().catch(() => null)) as any;
  return { res, data };
};

// Payment Piti → status Qrave. Refund sebagian (status tetap paid, refunded_amount > 0)
// diperlakukan REFUNDED seperti PARTIAL_REFUNDED di DOKU: perlu ditangani manual.
export const mapPitiStatus = (p: {
  status: string;
  refunded_amount?: number | null;
}): GatewayStatus => {
  switch (p.status) {
    case "paid":
      return (p.refunded_amount ?? 0) > 0 ? "REFUNDED" : "PAID";
    case "refunded":
      return "REFUNDED";
    case "expired":
      return "EXPIRED";
    case "failed":
      return "FAILED";
    default: // pending
      return "PENDING";
  }
};

// method "any" = pembeli belum memilih di halaman bayar.
const METHOD_BY_TYPE: Record<string, PaymentMethod> = {
  qris: "QRIS",
  va: "VIRTUAL_ACCOUNT",
  card: "CREDIT_CARD",
};

type PitiPayment = {
  id: string;
  reference: string;
  status: string;
  method: string;
  amount: number;
  refunded_amount?: number | null;
};

const isPayment = (p: any): p is PitiPayment =>
  p &&
  typeof p.id === "string" &&
  typeof p.status === "string" &&
  typeof p.amount === "number";

// Paling "maju" dulu: satu reference seharusnya satu payment, tapi Piti tidak
// menjamin reference unik. Bila ada lebih dari satu, yang sudah dibayar menentukan.
const RANK: Record<string, number> = { refunded: 4, paid: 3, pending: 2, expired: 1, failed: 0 };

const toTransaction = (p: PitiPayment): GatewayTransaction => ({
  status: mapPitiStatus(p),
  // `amount` = nominal yang kita minta. `total` bisa lebih besar bila biaya VA
  // dibebankan ke pembeli, jadi tidak dipakai untuk mencocokkan nominal.
  grossAmount: String(p.amount),
  transactionId: p.id,
  method: METHOD_BY_TYPE[p.method] ?? null,
});

// ---------------------------------------------------------------------------
// Webhook: header LayerbeatPay-Signature: t=<unix>,v1=<hex>
//   v1 = hex(HMAC-SHA256(whsec_…, `${t}.${raw body}`))
// ---------------------------------------------------------------------------

export const pitiSignature = (secret: string, timestamp: string, rawBody: Buffer | string) =>
  createHmac("sha256", secret)
    .update(`${timestamp}.`)
    .update(rawBody)
    .digest("hex");

const parseSignatureHeader = (value: string) => {
  const parts = new Map<string, string[]>();
  for (const item of value.split(",")) {
    const [k, v] = item.split("=", 2).map((s) => s.trim());
    if (!k || !v) continue;
    parts.set(k, [...(parts.get(k) ?? []), v]);
  }
  return { t: parts.get("t")?.[0], v1: parts.get("v1") ?? [] };
};

const invalidSignature = () =>
  new HttpError(401, "invalid_signature", undefined, "Invalid signature");

const safeEqualHex = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

// Hanya bagian yang dipakai. Status TIDAK diambil dari sini: service memanggil getStatus().
const eventSchema = z.object({
  type: z.string().min(1),
  business_id: z.string().nullish(), // Multi-Merchant: merchant pemilik event
  data: z.object({
    reference: z.string().optional(),
    payment_id: z.string().optional(),
  }).loose(),
});

export const pitiGateway: PaymentGateway = {
  name: NAME,

  isConfigured: () => Boolean(env.PITI_SECRET_KEY),

  // Akun Piti Qrave terdaftar untuk langganan; uang order harus ke mitra restorannya.
  requiresOrderMerchant: true,

  async createCheckout(input: CheckoutInput) {
    const { res, data } = await call("POST", "/v1/payments", {
      // Satu reference = satu checkout Qrave, jadi aman dipakai sebagai key:
      // request yang terkirim ulang tidak membuat payment kedua.
      idempotencyKey: input.reference,
      merchantId: input.merchantId,
      body: {
        amount: input.amount.toNumber(), // IDR, bilangan bulat
        reference: input.reference,
        // Pembeli memilih QRIS / VA / kartu di halaman bayar Piti.
        method: "any",
        expires_in: input.expiryMinutes * 60,
        description: input.itemName.slice(0, 255),
        metadata: { source: "qrave" },
        ...(env.PITI_RETURN_URL ? { return_url: env.PITI_RETURN_URL } : {}),
      },
    });
    const url = data?.checkout_url;
    if (!res.ok || typeof url !== "string")
      throw gatewayError(NAME, { status: res.status, body: data });
    // Tidak ada token popup: frontend redirect ke halaman bayar Piti.
    return { token: null, url };
  },

  async getStatus(reference: string, merchantId?: string | null) {
    const query = new URLSearchParams({ reference, limit: "10" });
    const { res, data } = await call("GET", `/v1/payments?${query}`, { merchantId });
    if (!res.ok || !Array.isArray(data?.data))
      throw gatewayError(NAME, { status: res.status, body: data });

    const payments = (data.data as unknown[]).filter(isPayment).filter(
      (p) => p.reference === reference,
    );
    if (payments.length === 0) return null;
    if (payments.length > 1) {
      logger.warn({ reference, ids: payments.map((p) => p.id) }, "piti: lebih dari satu payment untuk satu reference");
    }
    const best = payments.reduce((a, b) => ((RANK[b.status] ?? -1) > (RANK[a.status] ?? -1) ? b : a));
    return toTransaction(best);
  },

  // Piti tidak punya API pembatalan: payment pending habis sendiri setelah expires_in.
  // Bila pelanggan tetap membayar setelah order dibayar di kasir, alur NEEDS_REFUND yang menangani.
  async cancel() {},

  async parseNotification(req: WebhookRequest) {
    const secret = env.PITI_WEBHOOK_SECRET;
    if (!secret) throw gatewayUnavailable();

    const header = req.headers["layerbeatpay-signature"];
    if (typeof header !== "string" || !req.rawBody) throw invalidSignature();
    const { t, v1 } = parseSignatureHeader(header);
    if (!t || !/^\d+$/.test(t) || v1.length === 0) throw invalidSignature();
    if (Math.abs(Date.now() / 1000 - Number(t)) > SIGNATURE_TOLERANCE_SECONDS)
      throw invalidSignature();

    const expected = pitiSignature(secret, t, req.rawBody);
    if (!v1.some((sig) => safeEqualHex(expected, sig))) throw invalidSignature();

    const parsed = eventSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new HttpError(
        400,
        "validation_failed",
        z.flattenError(parsed.error).fieldErrors,
        "Invalid Data",
      );
    }
    const { type, data, business_id: businessId } = parsed.data;

    if (type.startsWith("payment.") && data.reference) return data.reference;

    // Event refund hanya membawa payment_id → ambil reference dari payment-nya.
    if (type.startsWith("refund.") && data.payment_id) {
      const path = `/v1/payments/${encodeURIComponent(data.payment_id)}`;
      let { res, data: payment } = await call("GET", path);
      // Payment milik sub-merchant tidak terlihat oleh akun induk (404) tanpa header-nya.
      if (res.status === 404 && businessId)
        ({ res, data: payment } = await call("GET", path, { merchantId: businessId }));
      if (!res.ok || typeof payment?.reference !== "string")
        throw gatewayError(NAME, { status: res.status, body: payment });
      return payment.reference;
    }

    // Event lain (webhook.test, merchant.*, invoice.*) → webhook.service mencatat & mengabaikan.
    return `event:${type}`;
  },
};
