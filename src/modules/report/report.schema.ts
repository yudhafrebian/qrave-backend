import z from "zod";

// Tanggal kalender outlet (YYYY-MM-DD), inklusif. Kosong = hari ini menurut zona waktu outlet.
export const reportRangeQuerySchema = z.object({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
});

export const topProductsQuerySchema = reportRangeQuerySchema.extend({
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

export type ReportRangeQuery = z.infer<typeof reportRangeQuerySchema>;
export type TopProductsQuery = z.infer<typeof topProductsQuerySchema>;
