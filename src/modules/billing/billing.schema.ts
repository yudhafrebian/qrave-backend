import z from "zod";

export const checkoutSchema = z.object({ planPriceId: z.uuid() });

export type CheckoutInput = z.infer<typeof checkoutSchema>;
