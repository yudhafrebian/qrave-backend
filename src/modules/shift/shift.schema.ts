import z from "zod";
import { paginationQuerySchema } from "../../lib/pagination";
import { moneyAmountSchema } from "../../lib/validation";

const notes = z.string().trim().min(1).max(300);

export const openShiftSchema = z.object({
  // Modal awal di laci (boleh 0).
  openingCash: moneyAmountSchema,
  notes: notes.optional(),
});

export const closeShiftSchema = z.object({
  // Uang di laci hasil hitung kasir.
  countedCash: moneyAmountSchema,
  notes: notes.optional(),
});

export const cashMovementSchema = z.object({
  type: z.enum(["CASH_IN", "CASH_OUT"]),
  amount: moneyAmountSchema.refine((v) => v > 0, "Harus lebih dari 0"),
  reason: z.string().trim().min(3).max(300),
});

export const listShiftsQuerySchema = paginationQuerySchema.extend({
  status: z.enum(["OPEN", "CLOSED"]).optional(),
  // Rentang waktu openedAt (ISO 8601).
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});

export type OpenShiftInput = z.infer<typeof openShiftSchema>;
export type CloseShiftInput = z.infer<typeof closeShiftSchema>;
export type CashMovementInput = z.infer<typeof cashMovementSchema>;
export type ListShiftsQuery = z.infer<typeof listShiftsQuerySchema>;
