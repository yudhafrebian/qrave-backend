import z from "zod";
import { paginationQuerySchema } from "../../lib/pagination";
import { isValidTimeZone } from "../../lib/validation";
import { otpCodeSchema } from "../otp/otp.schema";

const name = z.string().trim().min(2).max(100);
const optionalText = (max: number) => z.string().trim().min(1).max(max);

export const createBusinessSchema = z.object({
  name,
  legalName: optionalText(150).optional(),
  phone: optionalText(30).optional(),
  email: z.string().trim().toLowerCase().pipe(z.email()).optional(),
  address: optionalText(500).optional(),
});

// null = kosongkan field opsional.
export const updateBusinessSchema = z
  .object({
    name,
    legalName: optionalText(150).nullable(),
    phone: optionalText(30).nullable(),
    email: z.string().trim().toLowerCase().pipe(z.email()).nullable(),
    address: optionalText(500).nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: "Minimal satu field diisi" });

// OWNER hanya satu (pembuat business); lewat API hanya bisa menambah ADMIN.
export const addBusinessMemberSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
});

export const createOutletSchema = z.object({
  name,
  // Kode singkat unik per business, mis. "JKT-01".
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9-]{2,20}$/, "Hanya huruf, angka, dan '-' (2-20 karakter)"),
  phone: optionalText(30).optional(),
  address: optionalText(500).optional(),
  timezone: z.string().refine(isValidTimeZone, "Timezone tidak valid").default("Asia/Jakarta"),
});

export const listOutletsQuerySchema = paginationQuerySchema.extend({
  // Nama atau kode outlet.
  search: z.string().trim().min(1).max(100).optional(),
  active: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
});

export const outletStatusSchema = z.object({ active: z.boolean() });

// Tutup business permanen: ketik ulang nama business + kode OTP (purpose BUSINESS_CLOSE).
export const closeBusinessSchema = z.object({
  confirmName: z.string().trim().min(1).max(100),
  otpCode: otpCodeSchema,
});

export type CreateBusinessInput = z.infer<typeof createBusinessSchema>;
export type UpdateBusinessInput = z.infer<typeof updateBusinessSchema>;
export type CreateOutletInput = z.infer<typeof createOutletSchema>;
export type ListOutletsQuery = z.infer<typeof listOutletsQuerySchema>;
export type CloseBusinessInput = z.infer<typeof closeBusinessSchema>;
