import z from "zod";
import { paginationQuerySchema } from "../../lib/pagination";

const MAX_QTY = 1_000_000;
const quantity = z.number().int().min(0).max(MAX_QTY);
const reason = z.string().trim().min(3).max(300);

// Produk tanpa varian: productId saja. Produk bervarian: variantId wajib (stok per varian).
const target = {
  productId: z.uuid(),
  variantId: z.uuid().optional(),
};

export const stockTrackingSchema = z
  .object({
    ...target,
    trackStock: z.boolean(),
    // Stok awal yang siap dijual, wajib saat mulai melacak.
    quantity: quantity.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.trackStock && v.quantity === undefined) {
      ctx.addIssue({ code: "custom", path: ["quantity"], message: "Wajib diisi saat mulai melacak stok" });
    }
    if (!v.trackStock && v.quantity !== undefined) {
      ctx.addIssue({ code: "custom", path: ["quantity"], message: "Hanya untuk mulai melacak stok" });
    }
  });

// Batas stok menipis. null = hapus batas (tanpa peringatan).
export const stockThresholdSchema = z.object({
  ...target,
  lowStockThreshold: quantity.min(1).nullable(),
});

export const stockMovementSchema = z.discriminatedUnion("type", [
  // Barang masuk: quantity ditambahkan.
  z.object({
    type: z.literal("RESTOCK"),
    ...target,
    quantity: quantity.min(1),
    reason: reason.optional(),
  }),
  // Rusak / hilang / kedaluwarsa: quantity dikurangkan.
  z.object({ type: z.literal("WASTE"), ...target, quantity: quantity.min(1), reason }),
  // Hasil hitung fisik: quantity menjadi sisa stok yang baru (bukan selisih).
  z.object({ type: z.literal("CORRECTION"), ...target, quantity, reason }),
]);

export const listStockQuerySchema = z.object({
  tracked: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  // true = hanya yang menipis atau habis (sisa <= batas). Paket Pro.
  low: z.literal("true").optional(),
});

export const listMovementsQuerySchema = paginationQuerySchema.extend({
  productId: z.uuid().optional(),
  variantId: z.uuid().optional(),
  type: z.enum(["SALE", "RETURN", "RESTOCK", "WASTE", "CORRECTION"]).optional(),
  // Rentang waktu createdAt (ISO 8601).
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});

export type StockTrackingInput = z.infer<typeof stockTrackingSchema>;
export type StockThresholdInput = z.infer<typeof stockThresholdSchema>;
export type StockMovementInput = z.infer<typeof stockMovementSchema>;
export type ListStockQuery = z.infer<typeof listStockQuerySchema>;
export type ListMovementsQuery = z.infer<typeof listMovementsQuerySchema>;
