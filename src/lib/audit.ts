import type { Request } from "express";
import type { Prisma } from "../generated/prisma/client";
import type { ActorType } from "../generated/prisma/enums";

type Tx = Prisma.TransactionClient;

export type AuditMeta = {
  userId?: string | undefined;
  ipAddress?: string | undefined;
  userAgent?: string | undefined;
};

export type AuditInput = AuditMeta & {
  action: string; // format: "<entity>.<aksi>", mis. "outlet.update"
  entity: string; // nama model, mis. "Outlet"
  entityId?: string;
  businessId?: string;
  outletId?: string;
  actorType?: ActorType;
  oldValues?: unknown;
  newValues?: unknown;
  description?: string;
};

// Field yang tidak boleh masuk audit.
const SENSITIVE_KEYS = new Set([
  "passwordHash",
  "accountNumber",
  "tokenHash",
  "qrToken",
]);

// Decimal & Date → string lewat JSON, lalu buang field sensitif.
const toJson = (value: unknown): Prisma.InputJsonValue | undefined => {
  if (value === undefined || value === null) return undefined;
  return JSON.parse(
    JSON.stringify(value, (key, v) =>
      SENSITIVE_KEYS.has(key) ? undefined : v,
    ),
  ) as Prisma.InputJsonValue;
};

export const auditMetaFromReq = (req: Request): AuditMeta => ({
  userId: req.user?.id,
  ipAddress: req.ip,
  userAgent: req.get("user-agent"),
});

// Wajib dipanggil dengan `tx` dari prisma.$transaction supaya ikut rollback.
// Append-only: sengaja tidak ada fungsi update/delete.
export const writeAudit = (tx: Tx, input: AuditInput) =>
  tx.auditLog.create({
    data: {
      action: input.action,
      entity: input.entity,
      entityId: input.entityId ?? null,
      businessId: input.businessId ?? null,
      outletId: input.outletId ?? null,
      userId: input.userId ?? null,
      actorType: input.actorType ?? (input.userId ? "USER" : "SYSTEM"),
      oldValues: toJson(input.oldValues),
      newValues: toJson(input.newValues),
      description: input.description ?? null,
      ipAddress: input.ipAddress ?? null,
      userAgent: input.userAgent ?? null,
    },
  });
