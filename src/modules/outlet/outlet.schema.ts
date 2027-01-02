import z from "zod";
import { paginationQuerySchema } from "../../lib/pagination";
import { isValidTimeZone } from "../../lib/validation";

const optionalText = (max: number) => z.string().trim().min(1).max(max);

export const updateOutletSchema = z
  .object({
    name: z.string().trim().min(2).max(100),
    code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,20}$/),
    phone: optionalText(30).nullable(),
    address: optionalText(500).nullable(),
    timezone: z.string().refine(isValidTimeZone, "Timezone tidak valid"),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: "Minimal satu field diisi" });

const outletRole = z.enum(["MANAGER", "CASHIER", "KITCHEN_STAFF"]);

export const addOutletMemberSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  role: outletRole,
  // Wajib bila email belum terdaftar: akun staf dibuatkan dengan nama ini.
  name: z.string().trim().min(1).max(100).optional(),
});

export const listOutletMembersQuerySchema = paginationQuerySchema.extend({
  // Nama atau email staf.
  search: z.string().trim().min(1).max(100).optional(),
  role: outletRole.optional(),
});

export const updateOutletMemberSchema = z.object({ role: outletRole });

// Persen dengan maksimal 2 desimal (kolom Decimal(5,2)).
const rate = z
  .number()
  .min(0)
  .max(100)
  .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-9, "Maksimal 2 angka desimal");

const chargeMode = z.enum(["NONE", "INCLUDED", "ADDED"]);

// Satu "charge" (pajak / service): kalau mode NONE → nama & rate dikosongkan,
// selain NONE → nama wajib dan rate > 0.
const charge = z
  .object({ mode: chargeMode, name: optionalText(50).nullish(), rate: rate.default(0) })
  .superRefine((v, ctx) => {
    if (v.mode === "NONE") return;
    if (!v.name) ctx.addIssue({ code: "custom", path: ["name"], message: "Wajib diisi" });
    if (v.rate <= 0) ctx.addIssue({ code: "custom", path: ["rate"], message: "Harus lebih dari 0" });
  })
  .transform((v) =>
    v.mode === "NONE" ? { mode: v.mode, name: null, rate: 0 } : { mode: v.mode, name: v.name!, rate: v.rate },
  );

export const chargeSettingSchema = z.object({ tax: charge, serviceCharge: charge });

export type UpdateOutletInput = z.infer<typeof updateOutletSchema>;
export type ChargeSettingInput = z.infer<typeof chargeSettingSchema>;
export type ListOutletMembersQuery = z.infer<typeof listOutletMembersQuerySchema>;
export type OutletRoleInput = z.infer<typeof outletRole>;
