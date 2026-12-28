import { randomBytes } from "node:crypto";
import { env } from "../../config/env";
import { prisma } from "../../config/prisma";
import { writeAudit, type AuditMeta } from "../../lib/audit";
import { notFoundError } from "../../lib/errors";
import { isOrderPaymentAvailable } from "../piti-sub-merchant/order-merchant";
import { ensureFound } from "../../lib/tenant-guard";
import { getOutletMenu } from "../catalog/catalog.service";
import { getEntitlement } from "../plan/plan.service";
import type { CreateTableInput, UpdateTableInput } from "./table.schema";
import * as repo from "./table.repository";

// Outlet yang sedang diakses (dari req.outlet).
export type OutletRef = { id: string; businessId: string };

// 16 byte acak → 22 karakter base64url. Tidak bisa ditebak, aman di URL.
const generateQrToken = () => randomBytes(16).toString("base64url");

// Link yang dicetak jadi QR. Halaman /t/:qrToken ada di frontend.
export const qrUrl = (qrToken: string) => `${env.WEB_ORIGIN}/t/${qrToken}`;

const withQrUrl = <T extends { qrToken: string }>(table: T) => ({
  ...table,
  qrUrl: qrUrl(table.qrToken),
});

// ---------------------------------------------------------------------------
// Kelola meja (staf outlet)
// ---------------------------------------------------------------------------

export const listTables = async (outletId: string) =>
  (await repo.findTables(outletId)).map(withQrUrl);

export const createTable = (
  outlet: OutletRef,
  input: CreateTableInput,
  meta: AuditMeta,
) =>
  prisma.$transaction(async (tx) => {
    const table = await repo.createTable(tx, {
      ...input,
      outletId: outlet.id,
      qrToken: generateQrToken(),
    });
    await writeAudit(tx, {
      ...meta,
      action: "table.create",
      entity: "RestaurantTable",
      entityId: table.id,
      businessId: outlet.businessId,
      outletId: outlet.id,
      newValues: table,
    });
    return withQrUrl(table);
  });

export const updateTable = (
  outlet: OutletRef,
  tableId: string,
  input: UpdateTableInput,
  meta: AuditMeta,
) =>
  prisma.$transaction(async (tx) => {
    const before = ensureFound(
      await repo.findTableById(tx, outlet.id, tableId),
    );
    const after = await repo.updateTable(tx, tableId, input);
    await writeAudit(tx, {
      ...meta,
      action: "table.update",
      entity: "RestaurantTable",
      entityId: tableId,
      businessId: outlet.businessId,
      outletId: outlet.id,
      oldValues: before,
      newValues: after,
    });
    return withQrUrl(after);
  });

// Ganti token QR (mis. QR lama bocor / difoto pelanggan). QR lama langsung tidak berlaku.
export const rotateQrToken = (
  outlet: OutletRef,
  tableId: string,
  meta: AuditMeta,
) =>
  prisma.$transaction(async (tx) => {
    ensureFound(await repo.findTableById(tx, outlet.id, tableId));
    const table = await repo.updateTable(tx, tableId, {
      qrToken: generateQrToken(),
    });
    await writeAudit(tx, {
      ...meta,
      action: "table.rotate-qr",
      entity: "RestaurantTable",
      entityId: tableId,
      businessId: outlet.businessId,
      outletId: outlet.id,
    });
    return withQrUrl(table);
  });

// ---------------------------------------------------------------------------
// Publik: pelanggan scan QR (tanpa login)
// ---------------------------------------------------------------------------

// Dipakai juga oleh modul order (order dari QR).
export const resolvePublicTable = async (qrToken: string) => {
  const table = await repo.findTableByQrToken(qrToken);
  if (!table || !table.active || !table.outlet.active || !table.outlet.business.active) {
    throw notFoundError();
  }

  const { features } = await getEntitlement(prisma, table.outlet.businessId);
  if (!features.qrOrdering) throw notFoundError();

  return { ...table, features };
};


// Meja / outlet / business nonaktif, atau paket tanpa fitur QR → 404.
// Sengaja tidak membedakan alasannya supaya tidak membocorkan info ke publik.
export const getPublicTable = async (qrToken: string) => {
  const table = await resolvePublicTable(qrToken);

  const { outlet, features } = table;

  const menu = await getOutletMenu({
    id: outlet.id,
    businessId: outlet.businessId,
    timezone: outlet.timezone,
  });
  return {
    business: { name: outlet.business.name },
    outlet: {
      id: outlet.id,
      name: outlet.name,
      address: outlet.address,
      phone: outlet.phone,
      timezone: outlet.timezone,
    },
    table: { id: table.id, name: table.name },
    // false → frontend menyembunyikan "Bayar online" dan menampilkan "Bayar di kasir".
    // Paket punya fitur onlinePayment DAN gateway order aktif (Piti: business punya mitra live).
    onlinePayment: features.onlinePayment && (await isOrderPaymentAvailable(outlet.businessId)),
    menu,
  };
};
