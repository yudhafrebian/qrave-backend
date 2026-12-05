import z from "zod";

const name = z.string().trim().min(1).max(50);
const capacity = z.number().int().min(1).max(100);

export const createTableSchema = z.object({
  name,
  capacity: capacity.default(2),
});

export const updateTableSchema = z
  .object({ name, capacity, active: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, {
    message: "Minimal satu field diisi",
  });

// Format token yang dibuat generateQrToken (base64url). Selain itu → 404.
export const qrTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);

export type CreateTableInput = z.infer<typeof createTableSchema>;
export type UpdateTableInput = z.infer<typeof updateTableSchema>;
