import z from "zod";
import { env } from "../../config/env";
import { HttpError } from "../errors";
import type { GatewayTransaction, PaymentGateway } from "./types";

// Gateway tiruan untuk LOAD TEST saja (LOAD_TEST=true, ditolak di production).
// Tidak menghubungi pihak luar, jadi sandbox Midtrans/DOKU tidak dibanjiri request.
//
// Alur: createCheckout menyimpan nominal → webhook POST /webhooks/fake { reference }
// menandai lunas → getStatus mengembalikan PAID. Disimpan di memori proses
// (cukup untuk satu instance saat load test).

const NAME = "fake";

// Kira-kira waktu respons API gateway sungguhan, supaya beban di server mirip.
const LATENCY_MS = 300;

const transactions = new Map<string, { amount: string; paid: boolean }>();

const delay = () => new Promise((resolve) => setTimeout(resolve, LATENCY_MS));

const notificationSchema = z.object({ reference: z.string().min(1).max(100) });

export const fakeGateway: PaymentGateway = {
  name: NAME,

  isConfigured: () => env.LOAD_TEST,

  async createCheckout(input) {
    await delay();
    transactions.set(input.reference, {
      amount: input.amount.toFixed(2),
      paid: false,
    });
    return {
      token: `fake-${input.reference}`,
      url: `https://fake-gateway.invalid/pay/${input.reference}`,
    };
  },

  async getStatus(reference): Promise<GatewayTransaction | null> {
    await delay();
    const trx = transactions.get(reference);
    if (!trx) return null;
    return {
      status: trx.paid ? "PAID" : "PENDING",
      grossAmount: trx.amount,
      transactionId: trx.paid ? `fake-trx-${reference}` : null,
      method: trx.paid ? "QRIS" : null,
    };
  },

  async cancel(reference) {
    transactions.delete(reference);
  },

  // Load test berperan sebagai gateway: body { reference } = transaksi ini lunas.
  parseNotification(req) {
    const parsed = notificationSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new HttpError(400, "validation_failed", undefined, "Invalid Data");
    }
    const trx = transactions.get(parsed.data.reference);
    if (trx) trx.paid = true;
    return parsed.data.reference;
  },
};
