import z from "zod";
import { otpCodeSchema } from "../otp/otp.schema";

// Kode OTP dari POST /auth/otp dengan purpose ACCOUNT_DELETION.
export const requestDeletionSchema = z.object({
  otpCode: otpCodeSchema,
});
