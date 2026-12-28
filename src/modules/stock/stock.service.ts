import { prisma } from "../../config/prisma";
import type { Prisma } from "../../generated/prisma/client";
import type { StockMovementType } from "../../generated/prisma/enums";
import { writeAudit, type AuditMeta } from "../../lib/audit";
import { HttpError, notFoundError } from "../../lib/errors";
import {
  claimIdempotencyKey,
  findStoredResponse,
  saveIdempotentResponse,
  type Idempotency,
} from "../../lib/idempotency";
import { paginated } from "../../lib/pagination";
import { isSoldOut } from "../../lib/sold-out";
import { publishSoldOut, type SoldOutChange } from "../catalog/catalog.service";
import * as repo from "./stock.repository";
import type { StockRow, StockTarget } from "./stock.repository";
import type {
  ListMovementsQuery,
  ListStockQuery,
  StockMovementInput,
  StockTrackingInput,
} from "./stock.schema";

type Tx = Prisma.TransactionClient;
export type StockOutlet = { id: string; businessId: string; timezone: string };

const keyOf = (t: StockTarget) => t.variantId ?? t.productId;

// ---------------------------------------------------------------------------
// Inti: ubah jumlah + catat riwayat, selalu berpasangan
// ---------------------------------------------------------------------------

type Change = { row: StockRow; delta: number };

type MovementInfo = {
  type: StockMovementType;
  orderId?: string | undefined;
  userId?: string | undefined;
  reason?: string | undefined;
};

// Baris harus sudah dikunci (lockStockRows). Mengembalikan perubahan status habis,
// untuk dikirim ke layar kasir SETELAH commit (publishStockChanges).
const applyChanges = async (tx: Tx, outlet: StockOutlet, changes: Change[]) => {
  const soldOut: SoldOutChange[] = [];
  for (const { row, delta } of changes) {
    const after = { ...row, stockQty: row.stockQty + delta };
    await repo.updateStockRow(tx, row, { stockQty: after.stockQty });
    const now = isSoldOut(after, outlet.timezone);
    if (now !== isSoldOut(row, outlet.timezone)) {
      soldOut.push({
        productId: row.productId,
        variantId: row.variantId,
        soldOut: now,
        soldOutDate: row.soldOutDate,
      });
    }
  }
  return soldOut;
};

const recordChanges = (tx: Tx, outletId: string, changes: Change[], info: MovementInfo) =>
  repo.createMovements(
    tx,
    changes.map(({ row, delta }) => ({
      outletId,
      productId: row.productId,
      variantId: row.variantId,
      type: info.type,
      quantity: delta,
      balanceAfter: row.stockQty + delta,
      orderId: info.orderId ?? null,
      createdById: info.userId ?? null,
      reason: info.reason ?? null,
    })),
  );

export const publishStockChanges = (outletId: string, changes: SoldOutChange[]) =>
  changes.forEach((c) => publishSoldOut(outletId, c));

// ---------------------------------------------------------------------------
// Dipakai modul order & payment (di dalam transaksi mereka)
// ---------------------------------------------------------------------------

type OrderLine = StockTarget & { quantity: number; trackStock: boolean };

export type StockReservation = {
  // Per baris (urutan sama dengan input): jumlah yang dipotong, 0 = stok tidak dihitung.
  held: number[];
  changes: Change[];
  soldOut: SoldOutChange[];
};

// Potong stok untuk baris order baru. Dipanggil SEBELUM order disimpan; setelah ada id-nya,
// catat riwayatnya dengan recordSale. Baris stok terkunci sampai commit, jadi dua pelanggan
// yang berebut sisa terakhir antre di sini: satu berhasil, satu ditolak.
export const reserveStock = async (
  tx: Tx,
  outlet: StockOutlet,
  lines: OrderLine[],
): Promise<StockReservation> => {
  const tracked = lines.filter((l) => l.trackStock);
  if (tracked.length === 0) return { held: lines.map(() => 0), changes: [], soldOut: [] };

  const rows = new Map(
    (await repo.lockStockRows(tx, outlet.id, tracked))
      .filter((r) => r.trackStock)
      .map((r) => [keyOf(r), r]),
  );
  // Produk yang sama bisa muncul di beberapa baris (mis. beda modifier) → dijumlahkan.
  const needed = new Map<string, number>();
  for (const l of tracked) needed.set(keyOf(l), (needed.get(keyOf(l)) ?? 0) + l.quantity);

  const errors: Record<string, string[]> = {};
  lines.forEach((l, i) => {
    const row = rows.get(keyOf(l));
    if (!row || needed.get(keyOf(l))! <= row.stockQty) return;
    errors[`items.${i}.${l.variantId ? "variantId" : "productId"}`] = [
      row.stockQty === 0 ? "sold_out" : `insufficient_stock:${row.stockQty}`,
    ];
  });
  if (Object.keys(errors).length > 0) {
    throw new HttpError(400, "invalid_order_items", errors, "Some items cannot be ordered");
  }

  const changes = [...rows].map(([key, row]) => ({ row, delta: -needed.get(key)! }));
  return {
    held: lines.map((l) => (rows.has(keyOf(l)) ? l.quantity : 0)),
    changes,
    soldOut: await applyChanges(tx, outlet, changes),
  };
};

export const recordSale = async (
  tx: Tx,
  outletId: string,
  reservation: StockReservation,
  info: { orderId: string; userId?: string | undefined },
) => {
  if (reservation.changes.length === 0) return;
  await recordChanges(tx, outletId, reservation.changes, { type: "SALE", ...info });
};

// Kembalikan stok item order (batal, dihapus, refund dengan returnStock). Order harus sudah
// dikunci. Aman dipanggil dua kali: stockHeld dinolkan, jadi tidak pernah kembali dobel.
// itemIds kosong = semua item order.
export const returnOrderStock = async (
  tx: Tx,
  outlet: StockOutlet,
  orderId: string,
  options: { itemIds?: string[]; userId?: string | undefined; reason?: string | undefined } = {},
): Promise<SoldOutChange[]> => {
  const items = await repo.findHeldItems(tx, orderId, options.itemIds);
  if (items.length === 0) return [];
  await repo.clearHeldItems(tx, items.map((i) => i.id));

  const totals = new Map<string, StockTarget & { quantity: number }>();
  for (const { productId, variantId, stockHeld } of items) {
    if (!productId) continue; // produk sudah dihapus dari katalog
    const key = keyOf({ productId, variantId });
    const quantity = (totals.get(key)?.quantity ?? 0) + stockHeld;
    totals.set(key, { productId, variantId, quantity });
  }
  // Pelacakan sudah dimatikan sejak order dibuat → tidak ada stok yang perlu ditambah.
  const rows = (await repo.lockStockRows(tx, outlet.id, [...totals.values()])).filter(
    (r) => r.trackStock,
  );
  if (rows.length === 0) return [];
  const changes = rows.map((row) => ({ row, delta: totals.get(keyOf(row))!.quantity }));
  const soldOut = await applyChanges(tx, outlet, changes);
  await recordChanges(tx, outlet.id, changes, {
    type: "RETURN",
    orderId,
    userId: options.userId,
    reason: options.reason,
  });
  return soldOut;
};

// ---------------------------------------------------------------------------
// Kelola stok (MANAGER)
// ---------------------------------------------------------------------------

const toStock = (row: StockRow, timezone: string) => ({
  productId: row.productId,
  variantId: row.variantId,
  trackStock: row.trackStock,
  stockQty: row.trackStock ? row.stockQty : null,
  soldOut: isSoldOut(row, timezone),
});

// Produk/varian yang belum dijual di outlet ini, atau varian milik produk lain → 404.
const lockTarget = async (
  tx: Tx,
  outletId: string,
  input: { productId: string; variantId?: string | undefined },
) => {
  const target = { productId: input.productId, variantId: input.variantId ?? null };
  const [row] = await repo.lockStockRows(tx, outletId, [target]);
  if (!row || row.productId !== target.productId) throw notFoundError();
  return row;
};

export const setStockTracking = async (
  outlet: StockOutlet,
  input: StockTrackingInput,
  meta: AuditMeta,
) => {
  const result = await prisma.$transaction(async (tx) => {
    const row = await lockTarget(tx, outlet.id, input);
    const wasSoldOut = isSoldOut(row, outlet.timezone);

    if (input.trackStock) {
      if (row.trackStock) {
        throw new HttpError(
          409,
          "stock_already_tracked",
          undefined,
          "Stock is already tracked; record a correction to change the quantity",
        );
      }
      if (!row.variantId && (await repo.countActiveVariants(tx, row.productId)) > 0) {
        throw new HttpError(
          409,
          "stock_per_variant",
          { variantId: ["required"] },
          "This product has variants; track stock per variant",
        );
      }
    }

    const after: StockRow = {
      ...row,
      trackStock: input.trackStock,
      stockQty: input.trackStock ? input.quantity! : row.stockQty,
    };
    await repo.updateStockRow(tx, row, {
      trackStock: after.trackStock,
      stockQty: after.stockQty,
    });
    if (input.trackStock) {
      await recordChanges(
        tx,
        outlet.id,
        [{ row, delta: after.stockQty - row.stockQty }],
        { type: "CORRECTION", userId: meta.userId, reason: "Stok awal" },
      );
    }
    await writeAudit(tx, {
      ...meta,
      action: input.trackStock ? "stock.track" : "stock.untrack",
      entity: row.variantId ? "OutletProductVariant" : "OutletProduct",
      entityId: row.id,
      businessId: outlet.businessId,
      outletId: outlet.id,
      oldValues: { trackStock: row.trackStock, stockQty: row.stockQty },
      newValues: { trackStock: after.trackStock, stockQty: after.stockQty },
    });
    const data = toStock(after, outlet.timezone);
    return { data, changed: data.soldOut !== wasSoldOut, soldOutDate: row.soldOutDate };
  });

  const { data } = result;
  if (result.changed) {
    publishSoldOut(outlet.id, {
      productId: data.productId,
      variantId: data.variantId,
      soldOut: data.soldOut,
      soldOutDate: result.soldOutDate,
    });
  }
  return data;
};

const deltaFor = (input: StockMovementInput, current: number) => {
  if (input.type === "RESTOCK") return input.quantity;
  if (input.type === "CORRECTION") return input.quantity - current;
  if (input.quantity > current) {
    throw new HttpError(
      409,
      "insufficient_stock",
      { quantity: [`maximum_${current}`] },
      "Quantity is larger than the current stock",
    );
  }
  return -input.quantity;
};

type StockState = ReturnType<typeof toStock>;

export const recordStockMovement = async (
  outlet: StockOutlet,
  input: StockMovementInput,
  meta: AuditMeta,
  idem: Idempotency | null = null,
): Promise<StockState> => {
  const stored = await findStoredResponse<StockState>(idem);
  if (stored) return stored;

  const result = await prisma.$transaction(async (tx) => {
    const replay = await claimIdempotencyKey<StockState>(tx, idem);
    if (replay) return { data: replay, soldOut: [] };
    const row = await lockTarget(tx, outlet.id, input);
    if (!row.trackStock) {
      throw new HttpError(
        409,
        "stock_not_tracked",
        undefined,
        "Turn on stock tracking for this item first",
      );
    }
    const change = { row, delta: deltaFor(input, row.stockQty) };
    const soldOut = await applyChanges(tx, outlet, [change]);
    await recordChanges(tx, outlet.id, [change], {
      type: input.type,
      userId: meta.userId,
      reason: input.reason,
    });
    const after = { ...row, stockQty: row.stockQty + change.delta };
    await writeAudit(tx, {
      ...meta,
      action: `stock.${input.type.toLowerCase()}`,
      entity: row.variantId ? "OutletProductVariant" : "OutletProduct",
      entityId: row.id,
      businessId: outlet.businessId,
      outletId: outlet.id,
      oldValues: { stockQty: row.stockQty },
      newValues: { stockQty: after.stockQty },
      ...(input.reason ? { description: input.reason } : {}),
    });
    const data = toStock(after, outlet.timezone);
    await saveIdempotentResponse(tx, idem, data);
    return { data, soldOut };
  });
  publishStockChanges(outlet.id, result.soldOut);
  return result.data;
};

// Satu baris per hal yang bisa dihitung: produk tanpa varian, atau tiap varian.
export const listStock = async (outlet: StockOutlet, query: ListStockQuery) => {
  const products = await repo.findOutletStock(outlet.businessId, outlet.id);
  const rows = products.flatMap((p) => {
    const product = p.outletPrices[0]!;
    if (p._count.variants === 0) {
      return [
        {
          productName: p.name,
          variantName: null as string | null,
          sku: p.sku,
          ...toStock({ ...product, productId: p.id, variantId: null }, outlet.timezone),
        },
      ];
    }
    return p.variants.map((v) => {
      const state = toStock(
        { ...v.outletPrices[0]!, productId: p.id, variantId: v.id },
        outlet.timezone,
      );
      return {
        productName: p.name,
        variantName: v.name as string | null,
        sku: v.sku,
        ...state,
        // Produk ditandai habis hari ini → semua variannya ikut habis (sama seperti menu).
        soldOut:
          state.soldOut ||
          isSoldOut({ ...product, trackStock: false }, outlet.timezone),
      };
    });
  });
  return query.tracked === undefined ? rows : rows.filter((r) => r.trackStock === query.tracked);
};

export const listStockMovements = async (outletId: string, query: ListMovementsQuery) => {
  const { items, total } = await repo.findMovements(outletId, query);
  return paginated(items, total, query);
};
