import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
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

// DOKU Checkout (API non-SNAP) via fetch, tanpa SDK.
// Auth: Client ID + Secret Key, setiap request ditandatangani HMAC-SHA256.
// Semua istilah khas DOKU (invoice_number, transaction.status, service.id) berhenti di file ini.

const NAME = "doku";

const baseUrl = () =>
  env.DOKU_IS_PRODUCTION
    ? "https://api.doku.com"
    : "https://api-sandbox.doku.com";

const credentials = () => {
  if (!env.DOKU_CLIENT_ID || !env.DOKU_SECRET_KEY) throw gatewayUnavailable();
  return { clientId: env.DOKU_CLIENT_ID, secretKey: env.DOKU_SECRET_KEY };
};

// ---------------------------------------------------------------------------
// invoice_number: maks 30 karakter (bila kartu kredit aktif) & tanpa simbol.
// Reference kita "PAY-<uuid>" = 40 karakter, jadi UUID-nya dipadatkan ke base36:
// "PAY-0f8f...-..." ⇄ "PAY" + 25 karakter = 28 karakter, hanya huruf & angka.
// ---------------------------------------------------------------------------

const ID_LENGTH = 25; // 36^25 > 2^128

export const toInvoiceNumber = (reference: string) => {
  const dash = reference.indexOf("-");
  const hex = reference.slice(dash + 1).replace(/-/g, "");
  const id = BigInt(`0x${hex}`)
    .toString(36)
    .toUpperCase()
    .padStart(ID_LENGTH, "0");
  return reference.slice(0, dash) + id;
};

// null = bukan invoice buatan Qrave (mis. tes dari dashboard DOKU).
export const fromInvoiceNumber = (invoice: string) => {
  const prefix = invoice.slice(0, -ID_LENGTH);
  const id = invoice.slice(-ID_LENGTH).toLowerCase();
  if (!prefix || !/^[a-z]+$/i.test(prefix) || !/^[0-9a-z]+$/.test(id))
    return null;

  let n = 0n;
  for (const c of id) n = n * 36n + BigInt(parseInt(c, 36));
  const hex = n.toString(16).padStart(32, "0");
  if (hex.length > 32) return null;
  return `${prefix}-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

// ---------------------------------------------------------------------------
// Signature non-SNAP:
//   Client-Id:<id>\nRequest-Id:<id>\nRequest-Timestamp:<ts>\nRequest-Target:<path>[\nDigest:<base64 sha256 body>]
//   → "HMACSHA256=" + base64(HMAC-SHA256(secretKey, komponen))
// Digest hanya untuk request yang punya body (POST).
// ---------------------------------------------------------------------------

export const dokuSignature = (
  secretKey: string,
  c: {
    clientId: string;
    requestId: string;
    timestamp: string;
    target: string;
    body?: string | Buffer;
  },
) => {
  const lines = [
    `Client-Id:${c.clientId}`,
    `Request-Id:${c.requestId}`,
    `Request-Timestamp:${c.timestamp}`,
    `Request-Target:${c.target}`,
  ];
  if (c.body !== undefined) {
    lines.push(
      `Digest:${createHash("sha256").update(c.body).digest("base64")}`,
    );
  }
  const hmac = createHmac("sha256", secretKey)
    .update(lines.join("\n"))
    .digest("base64");
  return `HMACSHA256=${hmac}`;
};

// "2026-12-03T07:15:00Z" (UTC, tanpa milidetik)
const timestampNow = () => `${new Date().toISOString().slice(0, 19)}Z`;

const call = async (
  method: "GET" | "POST",
  target: string,
  payload?: unknown,
) => {
  const { clientId, secretKey } = credentials();
  // Body yang ditandatangani harus PERSIS sama dengan yang dikirim.
  const body = payload === undefined ? undefined : JSON.stringify(payload);
  const requestId = randomUUID();
  const timestamp = timestampNow();

  const res = await fetch(`${baseUrl()}${target}`, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      Accept: "application/json",
      "Client-Id": clientId,
      "Request-Id": requestId,
      "Request-Timestamp": timestamp,
      Signature: dokuSignature(secretKey, {
        clientId,
        requestId,
        timestamp,
        target,
        body,
      }),
    },
    body,
  });
  const data = (await res.json().catch(() => null)) as any;
  return { res, data };
};

// Di DOKU Checkout, FAILED BUKAN status akhir: pelanggan bisa memilih metode lain
// di halaman yang sama. Jadi FAILED/TIMEOUT/REDIRECT diperlakukan masih PENDING;
// checkout ditutup oleh EXPIRED (payment_due_date habis).
export const mapDokuStatus = (status: string): GatewayStatus => {
  switch (status) {
    case "SUCCESS":
      return "PAID";
    case "EXPIRED":
      return "EXPIRED";
    case "REFUNDED":
    case "PARTIAL_REFUNDED":
    case "VOIDED":
      return "REFUNDED";
    default: // PENDING, FAILED, TIMEOUT, REDIRECT
      return "PENDING";
  }
};

// service.id DOKU → metode pembayaran Qrave.
const METHOD_BY_SERVICE: Record<string, PaymentMethod> = {
  QRIS: "QRIS",
  VIRTUAL_ACCOUNT: "VIRTUAL_ACCOUNT",
  EMONEY: "E_WALLET",
  CREDIT_CARD: "CREDIT_CARD",
};

// Body notifikasi: hanya invoice_number yang dipakai, status diambil ulang lewat API.
const notificationSchema = z.object({
  order: z.object({ invoice_number: z.string().min(1).max(64) }),
});

const header = (req: WebhookRequest, name: string) => {
  const v = req.headers[name.toLowerCase()];
  return typeof v === "string" ? v : undefined;
};

const invalidSignature = () =>
  new HttpError(401, "invalid_signature", undefined, "Invalid signature");

export const dokuGateway: PaymentGateway = {
  name: NAME,

  isConfigured: () => Boolean(env.DOKU_CLIENT_ID && env.DOKU_SECRET_KEY),

  async createCheckout(input: CheckoutInput) {
    const amount = input.amount.toNumber(); // IDR: bilangan bulat
    const { res, data } = await call("POST", "/checkout/v1/payment", {
      order: {
        invoice_number: toInvoiceNumber(input.reference),
        amount,
        line_items: [
          { name: input.itemName.slice(0, 255), price: amount, quantity: 1 },
        ],
      },
      // Menit sejak checkout dibuat.
      payment: { payment_due_date: input.expiryMinutes },
    });
    const url = data?.response?.payment?.url;
    if (!res.ok || typeof url !== "string")
      throw gatewayError(NAME, { status: res.status, body: data });
    // DOKU tidak punya token popup seperti Snap: frontend cukup redirect ke url.
    return { token: null, url };
  },

  async getStatus(reference: string) {
    const invoice = toInvoiceNumber(reference);
    const { res, data } = await call("GET", `/orders/v1/status/${invoice}`);
    // Belum memilih metode → 200 PENDING (service.id ""). 404 = invoice tidak dikenal.
    if (res.status === 404) return null;
    const status = data?.transaction?.status;
    const amount = data?.order?.amount;
    if (
      !res.ok ||
      typeof status !== "string" ||
      amount === undefined ||
      amount === null
    )
      throw gatewayError(NAME, { status: res.status, body: data });

    return {
      status: mapDokuStatus(status),
      grossAmount: String(amount),
      transactionId: null, // DOKU Checkout tidak memberi id transaksi; invoice_number sudah unik
      method: METHOD_BY_SERVICE[data?.service?.id] ?? null,
    };
  },

  // DOKU Checkout tidak punya API pembatalan: link bayar habis sendiri saat
  // payment_due_date lewat. Bila pelanggan tetap membayar setelah order dibayar
  // di kasir, alur NEEDS_REFUND yang menangani.
  async cancel() {},

  parseNotification(req: WebhookRequest) {
    const { clientId, secretKey } = credentials();
    const requestId = header(req, "Request-Id");
    const timestamp = header(req, "Request-Timestamp");
    const signature = header(req, "Signature");
    if (
      header(req, "Client-Id") !== clientId ||
      !requestId ||
      !timestamp ||
      !signature ||
      !req.rawBody
    ) {
      throw invalidSignature();
    }

    // Request-Target = path URL notifikasi kita, mis. /api/v1/webhooks/doku.
    const expected = dokuSignature(secretKey, {
      clientId,
      requestId,
      timestamp,
      target: req.path,
      body: req.rawBody,
    });
    const a = Buffer.from(expected);
    const b = Buffer.from(signature);
    if (a.length !== b.length || !timingSafeEqual(a, b))
      throw invalidSignature();

    const parsed = notificationSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new HttpError(
        400,
        "validation_failed",
        z.flattenError(parsed.error).fieldErrors,
        "Invalid Data",
      );
    }
    const invoice = parsed.data.order.invoice_number;
    // Invoice asing dikembalikan apa adanya → webhook.service mencatatnya & mengabaikan.
    return fromInvoiceNumber(invoice) ?? invoice;
  },
};
