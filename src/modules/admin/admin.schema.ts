import z from "zod";
import { paginationQuerySchema } from "../../lib/pagination";

export const listUsersQuerySchema = paginationQuerySchema.extend({
  search: z.string().trim().min(1).max(100).optional(),
});

export const userIdParamSchema = z.object({
  id: z.uuid(),
});

export const updateUserStatusSchema = z.object({
  active: z.boolean(),
  // Alasan internal, tercatat di audit log.
  reason: z.string().trim().min(3).max(500).optional(),
});

const planChoice = {
  planCode: z.string().trim().toUpperCase().min(1),
  interval: z.enum(["MONTHLY", "YEARLY"]),
};

// Toleransi jam: tanggal bayar boleh sedikit di depan jam server.
const PAID_AT_SKEW_MS = 5 * 60 * 1000;

// PAID: owner sudah membayar di luar gateway (mis. transfer bank) → pembayaran
//       dicatat & invoice terbit. COMPLIMENTARY: tanpa pembayaran (kompensasi,
//       uji coba, mitra), wajib alasan, tidak ada invoice.
export const activateSubscriptionSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("PAID"),
    ...planChoice,
    amount: z.number().int().positive().max(1_000_000_000),
    method: z.enum(["BANK_TRANSFER", "CASH", "OTHER"]),
    paidAt: z.iso
      .datetime({ offset: true })
      .transform((v) => new Date(v))
      .refine((d) => d.getTime() <= Date.now() + PAID_AT_SKEW_MS, "must not be in the future"),
    // Mis. nomor/berita transfer. Unik: mencegah pembayaran yang sama dicatat dua kali.
    reference: z.string().trim().min(1).max(100).optional(),
  }),
  z.object({
    mode: z.literal("COMPLIMENTARY"),
    ...planChoice,
    reason: z.string().trim().min(3).max(500),
  }),
]);

export type ActivateSubscriptionInput = z.infer<typeof activateSubscriptionSchema>;
