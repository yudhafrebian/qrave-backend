import z from "zod";

export const listTicketsQuerySchema = z.object({
  // Tanpa filter: tiket yang masih aktif (PENDING, IN_PROGRESS, READY).
  status: z.enum(["PENDING", "IN_PROGRESS", "READY", "CANCELLED"]).optional(),
  // Untuk polling: hanya tiket yang berubah setelah waktu ini (semua status,
  // supaya layar dapur tahu tiket mana yang harus dihapus).
  updatedSince: z.iso.datetime({ offset: true }).optional(),
});

// Dapur hanya maju: PENDING → IN_PROGRESS → READY.
export const updateKitchenStatusSchema = z.object({
  status: z.enum(["IN_PROGRESS", "READY"]),
});

export type ListTicketsQuery = z.infer<typeof listTicketsQuerySchema>;
