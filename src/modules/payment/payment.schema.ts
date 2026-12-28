import z from "zod";
import { moneyAmountSchema } from "../../lib/validation";

// Metode yang dicatat manual oleh kasir (uang / EDC / QRIS statis di kasir).
// Metode lewat payment gateway (VA, e-wallet, QRIS dinamis) ada di P5b.
export const MANUAL_METHODS = [
  "CASH",
  "DEBIT_CARD",
  "CREDIT_CARD",
  "QRIS",
  "BANK_TRANSFER",
  "OTHER",
] as const;

export const recordPaymentSchema = z
  .object({
    method: z.enum(MANUAL_METHODS),
    // Wajib untuk CASH: uang yang diterima dari pelanggan.
    cashReceived: moneyAmountSchema.optional(),
    // Mis. kode approval EDC / nomor referensi transfer.
    notes: z.string().trim().min(1).max(300).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.method === "CASH" && v.cashReceived === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["cashReceived"],
        message: "Wajib diisi untuk pembayaran tunai",
      });
    }
    if (v.method !== "CASH" && v.cashReceived !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["cashReceived"],
        message: "Hanya untuk pembayaran tunai",
      });
    }
  });

export const refundPaymentSchema = z.object({
  reason: z.string().trim().min(3).max(300),
  // true = barangnya kembali ke rak (stok bertambah). Kosong / false = dianggap terbuang.
  returnStock: z.boolean().optional(),
});

// Refund tunai dari laci kasir untuk item yang dibatalkan setelah order lunas.
// itemIds kosong = semua item yang tersisa (order dibatalkan seluruhnya).
export const cashRefundSchema = z.object({
  reason: z.string().trim().min(3).max(300),
  // true = barangnya kembali ke rak (stok bertambah). Kosong / false = dianggap terbuang.
  returnStock: z.boolean().optional(),
  itemIds: z
    .array(z.uuid())
    .min(1)
    .max(100)
    .refine((ids) => new Set(ids).size === ids.length, "Item tidak boleh dobel")
    .optional(),
});

export type RefundPaymentInput = z.infer<typeof refundPaymentSchema>;
export type CashRefundInput = z.infer<typeof cashRefundSchema>;
export type RecordPaymentInput = z.infer<typeof recordPaymentSchema>;
