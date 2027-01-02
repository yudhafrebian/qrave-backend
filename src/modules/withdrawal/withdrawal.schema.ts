import z from "zod";
import { WithdrawalStatus } from "../../generated/prisma/enums";
import { paginationQuerySchema } from "../../lib/pagination";
import { otpCodeSchema } from "../otp/otp.schema";

// Rupiah bulat. Minimal & fee dicek di service (dari env).
export const requestWithdrawalSchema = z.object({
  amount: z.number().int().positive(),
  otpCode: otpCodeSchema,
});
export type RequestWithdrawalInput = z.infer<typeof requestWithdrawalSchema>;

export const completeWithdrawalSchema = z.object({
  transferReference: z.string().trim().min(3).max(100),
});

export const withdrawalReasonSchema = z.object({
  reason: z.string().trim().min(3).max(500),
});

export const listWithdrawalsQuerySchema = paginationQuerySchema.extend({
  status: z.enum(WithdrawalStatus).optional(),
  // Rentang waktu requestedAt (ISO 8601).
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});
export type ListWithdrawalsQuery = z.infer<typeof listWithdrawalsQuerySchema>;
