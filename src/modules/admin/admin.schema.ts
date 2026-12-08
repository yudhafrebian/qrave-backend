import z from "zod";
import { paginationQuerySchema } from "../../lib/pagination";

export const listUsersQuerySchema = paginationQuerySchema.extend({
  search: z.string().trim().min(1).max(100).optional(),
});

export const userIdParamSchema = z.object({
  id: z.uuid(),
});

export const updateUserStatusSchema = z.object({
  active: z.boolean(),
  // Alasan internal, tercatat di audit log.
  reason: z.string().trim().min(3).max(500).optional(),
});

export const activateSubscriptionSchema = z.object({
  planCode: z.string().trim().toUpperCase().min(1),
  interval: z.enum(["MONTHLY", "YEARLY"]),
});
