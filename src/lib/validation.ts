import z from "zod";
import { HttpError } from "./errors";

// Validasi params/query di controller. Body tetap lewat validateBody di route.
export const parseOrThrow = <T extends z.ZodType>(
  schema: T,
  data: unknown,
): z.infer<T> => {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new HttpError(
      400,
      "validation_failed",
      z.flattenError(result.error).fieldErrors,
      "Invalid Data",
    );
  }
  return result.data;
};

// Param id di URL yang tidak valid diperlakukan sebagai "tidak ditemukan".
export const parseIdOr404 = (value: unknown): string => {
  const result = z.uuid().safeParse(value);
  if (!result.success)
    throw new HttpError(404, "not_found", undefined, "Data not found");
  return result.data;
};

export const isValidTimeZone = (tz: string): boolean => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

// true jika angka punya paling banyak `places` angka desimal.
export const hasMaxDecimals = (places: number) => (v: number) => {
  const factor = 10 ** places;
  return Math.abs(v * factor - Math.round(v * factor)) < 1e-6;
};

// Nominal uang dari body (kolom Decimal(12,2)).
export const moneyAmountSchema = z
  .number()
  .min(0)
  .max(9_999_999_999.99)
  .refine(hasMaxDecimals(2), "Maksimal 2 angka desimal");