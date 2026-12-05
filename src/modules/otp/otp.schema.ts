import z from "zod";
import { OtpPurpose } from "../../generated/prisma/enums";

export const requestOtpSchema = z.object({
  purpose: z.enum(OtpPurpose),
});

// Dipakai di body aksi sensitif (tarik dana, ganti rekening).
export const otpCodeSchema = z.string().regex(/^\d{6}$/, "must_be_6_digits");
