import z from "zod";
import { PAPER_WIDTHS } from "./receipt.text";

// Teks kosong → null.
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

// PUT = ganti seluruh pengaturan; field yang tidak dikirim kembali ke default.
export const receiptSettingSchema = z.object({
  header: optionalText(300),
  footer: optionalText(300),
  paperWidth: z
    .number()
    .int()
    .refine((v) => (PAPER_WIDTHS as readonly number[]).includes(v), "must be 58 or 80")
    .default(58),
  taxId: optionalText(40),
});

export type ReceiptSettingInput = z.infer<typeof receiptSettingSchema>;
