import { createHash, timingSafeEqual } from "node:crypto";
import z from "zod";
import { env } from "../../config/env";
import type { PaymentMethod } from "../../generated/prisma/enums";
import { HttpError } from "../errors";
import { gatewayError, gatewayUnavailable } from "./errors";
import type {
  CheckoutInput,
  GatewayStatus,
  PaymentGateway,
  WebhookRequest,
} from "./types";

// Midtrans Snap + Status API via fetch, tanpa SDK. Satu akun Midtrans milik Qrave.
// Semua istilah khas Midtrans (order_id, transaction_status, payment_type, Snap)
// berhenti di file ini.

const NAME = "midtrans";

const urls = () =>
  env.MIDTRANS_IS_PRODUCTION
    ? {
        snap: "https://app.midtrans.com/snap/v1/transactions",
        api: "https://api.midtrans.com",
      }
    : {
        snap: "https://app.sandbox.midtrans.com/snap/v1/transactions",
        api: "https://api.sandbox.midtrans.com",
      };

const serverKey = () => {
  if (!env.MIDTRANS_SERVER_KEY) throw gatewayUnavailable();
  return env.MIDTRANS_SERVER_KEY;
};

// Basic auth: base64("<server key>:")
const authHeader = () =>
  `Basic ${Buffer.from(`${serverKey()}:`).toString("base64")}`;

// "2026-12-01 03:00:00 +0000" (format yang diminta Midtrans)
const formatStartTime = (d: Date) =>
  `${d.toISOString().slice(0, 19).replace("T", " ")} +0000`;

// transaction_status (+ fraud_status untuk kartu) → status Qrave.
export const mapMidtransStatus = (
  transactionStatus: string,
  fraudStatus?: string | null,
): GatewayStatus => {
  switch (transactionStatus) {
    case "capture":
      if (fraudStatus === "accept" || !fraudStatus) return "PAID";
      return fraudStatus === "challenge" ? "PENDING" : "FAILED";
    case "settlement":
      return "PAID";
    case "pending":
      return "PENDING";
    case "expire":
      return "EXPIRED";
    case "refund":
    case "partial_refund":
    case "chargeback":
    case "partial_chargeback":
      return "REFUNDED";
    default: // deny, cancel, failure
      return "FAILED";
  }
};

// payment_type Midtrans → metode pembayaran Qrave.
const METHOD_BY_TYPE: Record<string, PaymentMethod> = {
  qris: "QRIS",
  gopay: "E_WALLET",
  shopeepay: "E_WALLET",
  bank_transfer: "VIRTUAL_ACCOUNT",
  echannel: "VIRTUAL_ACCOUNT",
  permata: "VIRTUAL_ACCOUNT",
  credit_card: "CREDIT_CARD",
};

type StatusBody = {
  status_code?: string;
  transaction_status?: string;
  fraud_status?: string;
  gross_amount?: string;
  transaction_id?: string;
  payment_type?: string;
};

// Field notifikasi yang dibutuhkan untuk verifikasi; field lain diabaikan.
const notificationSchema = z.object({
  order_id: z.string().min(1).max(64),
  status_code: z.string().min(1),
  gross_amount: z.string().min(1),
  signature_key: z.string().min(1),
});

// SHA512(order_id + status_code + gross_amount + ServerKey)
const verifySignature = (n: z.infer<typeof notificationSchema>) => {
  const expected = createHash("sha512")
    .update(`${n.order_id}${n.status_code}${n.gross_amount}${serverKey()}`)
    .digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(n.signature_key);
  return a.length === b.length && timingSafeEqual(a, b);
};

export const midtransGateway: PaymentGateway = {
  name: NAME,

  isConfigured: () => Boolean(env.MIDTRANS_SERVER_KEY),

  async createCheckout(input: CheckoutInput) {
    const grossAmount = input.amount.toNumber(); // IDR: bilangan bulat
    const res = await fetch(urls().snap, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: authHeader(),
      },
      body: JSON.stringify({
        transaction_details: {
          order_id: input.reference,
          gross_amount: grossAmount,
        },
        item_details: [
          {
            id: input.reference,
            price: grossAmount,
            quantity: 1,
            name: input.itemName.slice(0, 50),
          },
        ],
        // Transaksi & halaman Snap habis X menit sejak checkout.
        expiry: {
          start_time: formatStartTime(input.startAt),
          unit: "minutes",
          duration: input.expiryMinutes,
        },
        page_expiry: { duration: input.expiryMinutes, unit: "minutes" },
      }),
    });
    const body = (await res.json().catch(() => null)) as {
      token?: string;
      redirect_url?: string;
    } | null;
    if (!res.ok || !body?.token || !body.redirect_url)
      throw gatewayError(NAME, { status: res.status, body });
    return { token: body.token, url: body.redirect_url };
  },

  async getStatus(reference: string) {
    const res = await fetch(
      `${urls().api}/v2/${encodeURIComponent(reference)}/status`,
      {
        headers: { Accept: "application/json", Authorization: authHeader() },
      },
    );
    const body = (await res.json().catch(() => null)) as StatusBody | null;
    if (res.status === 404 || body?.status_code === "404") return null;
    if (!res.ok || !body?.transaction_status || !body.gross_amount)
      throw gatewayError(NAME, { status: res.status, body });

    return {
      status: mapMidtransStatus(body.transaction_status, body.fraud_status),
      grossAmount: body.gross_amount,
      transactionId: body.transaction_id ?? null,
      method: (body.payment_type && METHOD_BY_TYPE[body.payment_type]) || null,
    };
  },

  // 404 = pembeli belum memilih metode → tidak ada yang perlu dibatalkan.
  async cancel(reference: string) {
    const res = await fetch(
      `${urls().api}/v2/${encodeURIComponent(reference)}/cancel`,
      {
        method: "POST",
        headers: { Accept: "application/json", Authorization: authHeader() },
      },
    );
    const body = (await res.json().catch(() => null)) as {
      status_code?: string;
    } | null;
    if (res.status === 404 || body?.status_code === "404") return;
    if (!res.ok || (body?.status_code && !body.status_code.startsWith("2"))) {
      throw gatewayError(NAME, { status: res.status, body });
    }
  },

  parseNotification(req: WebhookRequest) {
    const parsed = notificationSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new HttpError(
        400,
        "validation_failed",
        z.flattenError(parsed.error).fieldErrors,
        "Invalid Data",
      );
    }
    if (!verifySignature(parsed.data)) {
      throw new HttpError(
        401,
        "invalid_signature",
        undefined,
        "Invalid signature",
      );
    }
    return parsed.data.order_id;
  },
};
