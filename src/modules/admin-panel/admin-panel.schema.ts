import z from "zod";
import { ActorType } from "../../generated/prisma/enums";
import { paginationQuerySchema } from "../../lib/pagination";

const booleanQuery = z.enum(["true", "false"]).transform((v) => v === "true");

export const listBusinessesQuerySchema = paginationQuerySchema.extend({
  // Nama, slug, atau email pemilik.
  search: z.string().trim().min(1).max(100).optional(),
  // Kode paket aktif, mis. BASIC.
  plan: z.string().trim().toUpperCase().min(1).max(20).optional(),
  subscriptionStatus: z.enum(["ACTIVE", "PAST_DUE"]).optional(),
  active: booleanQuery.optional(),
});

export const needsRefundQuerySchema = paginationQuerySchema.extend({
  // open = belum dikembalikan (default), resolved = sudah.
  status: z.enum(["open", "resolved"]).default("open"),
});

export const markRefundedSchema = z.object({
  // Nomor referensi refund di dashboard gateway / transfer bank.
  reference: z.string().trim().min(1).max(100),
});

// Alasan internal (tidak dikirim ke owner), tercatat di business & audit log.
export const suspendBusinessSchema = z.object({
  reason: z.string().trim().min(3).max(500),
});

// Body boleh kosong.
export const unsuspendBusinessSchema = z.preprocess(
  (v) => v ?? {},
  z.object({ reason: z.string().trim().min(3).max(500).optional() }),
);

export const listAuditLogsQuerySchema = paginationQuerySchema.extend({
  businessId: z.uuid().optional(),
  outletId: z.uuid().optional(),
  userId: z.uuid().optional(),
  entity: z.string().trim().min(1).max(50).optional(),
  entityId: z.string().trim().min(1).max(100).optional(),
  // Awalan nama aksi, mis. "payment." atau "subscription.expired".
  action: z.string().trim().min(1).max(100).optional(),
  actorType: z.enum(ActorType).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

export type ListBusinessesQuery = z.infer<typeof listBusinessesQuerySchema>;
export type NeedsRefundQuery = z.infer<typeof needsRefundQuerySchema>;
export type ListAuditLogsQuery = z.infer<typeof listAuditLogsQuerySchema>;
