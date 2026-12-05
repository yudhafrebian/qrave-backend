import z from "zod";
import { BankAccountStatus } from "../../generated/prisma/enums";
import { paginationQuerySchema } from "../../lib/pagination";
import { otpCodeSchema } from "../otp/otp.schema";

export const upsertBankAccountSchema = z.object({
  bankName: z.string().trim().min(2).max(50),
  accountName: z.string().trim().min(2).max(100),
  // Spasi/strip dibuang: "123-456 789" → "123456789".
  accountNumber: z
    .string()
    .transform((v) => v.replace(/[\s-]/g, ""))
    .pipe(z.string().regex(/^\d{5,20}$/, "digits_only")),
  otpCode: otpCodeSchema,
});
export type UpsertBankAccountInput = z.infer<typeof upsertBankAccountSchema>;

export const rejectSchema = z.object({
  reason: z.string().trim().min(3).max(500),
});

export const listBankAccountsQuerySchema = paginationQuerySchema.extend({
  status: z.enum(BankAccountStatus).optional(),
});
export type ListBankAccountsQuery = z.infer<typeof listBankAccountsQuerySchema>;
