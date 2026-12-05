import z from "zod";
import { paginationQuerySchema } from "../../lib/pagination";
import { MANUAL_STATUSES } from "./order.status";

const notes = z.string().trim().min(1).max(500);

const orderItemSchema = z.object({
  productId: z.uuid(),
  variantId: z.uuid().optional(),
  quantity: z.number().int().min(1).max(99),
  notes: notes.optional(),
  // Opsi modifier yang dipilih (masing-masing quantity 1).
  modifierOptionIds: z
    .array(z.uuid())
    .max(20)
    .default([])
    .refine(
      (ids) => new Set(ids).size === ids.length,
      "Tidak boleh ada opsi duplikat",
    ),
});

const items = z.array(orderItemSchema).min(1).max(50);
const customerName = z.string().trim().min(1).max(100);

// Order dari kasir (POS). Langsung PLACED (bayar belakangan).
export const createPosOrderSchema = z
  .object({
    orderType: z.enum(["DINE_IN", "TAKEAWAY"]),
    tableId: z.uuid().optional(),
    customerName: customerName.optional(),
    notes: notes.optional(),
    items,
  })
  .refine((v) => !(v.orderType === "TAKEAWAY" && v.tableId), {
    message: "Order TAKEAWAY tidak boleh memakai meja",
    path: ["tableId"],
  });

// Order dari QR meja (pelanggan). Selalu DINE_IN di meja dari token.
export const createQrOrderSchema = z.object({
  customerName: customerName.optional(),
  notes: notes.optional(),
  items,
});

export const listOrdersQuerySchema = paginationQuerySchema.extend({
  status: z
    .enum([
      "PENDING_PAYMENT",
      "PLACED",
      "IN_PREPARATION",
      "READY",
      "SERVED",
      "COMPLETED",
      "CANCELLED",
    ])
    .optional(),
  tableId: z.uuid().optional(),
  // Rentang waktu createdAt (ISO 8601).
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  // true = order berisi item yang ditandai dapur tidak tersedia & belum ditindaklanjuti kasir.
  needsAttention: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
});

export const updateOrderStatusSchema = z.object({
  status: z.enum(MANUAL_STATUSES),
});

export const cancelOrderSchema = z.object({
  reason: z.string().trim().min(3).max(300),
});

export type OrderItemInput = z.infer<typeof orderItemSchema>;
export type CreatePosOrderInput = z.infer<typeof createPosOrderSchema>;
export type CreateQrOrderInput = z.infer<typeof createQrOrderSchema>;
export type ListOrdersQuery = z.infer<typeof listOrdersQuerySchema>;
