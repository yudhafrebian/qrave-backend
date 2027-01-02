import { prisma } from "../../config/prisma";
import type { Prisma } from "../../generated/prisma/client";
import { toSkipTake } from "../../lib/pagination";
import type { ListMovementsQuery } from "./stock.schema";

// Semua query Prisma modul stock ada di sini.
type Tx = Prisma.TransactionClient;

export type StockTarget = { productId: string; variantId: string | null };

export type StockRow = StockTarget & {
  id: string;
  trackStock: boolean;
  stockQty: number;
  soldOutDate: Date | null;
  lowStockThreshold: number | null;
};

const rowSelect = {
  id: true,
  trackStock: true,
  stockQty: true,
  soldOutDate: true,
  lowStockThreshold: true,
} as const;

// Kunci baris stok (sampai transaksi selesai), lalu baca nilainya. Urutan kunci selalu sama
// (produk dulu, lalu varian, masing-masing urut id) supaya dua order dengan isi yang sama
// tapi urutan berbeda tidak saling mengunci (deadlock).
export const lockStockRows = async (
  tx: Tx,
  outletId: string,
  targets: StockTarget[],
): Promise<StockRow[]> => {
  const productIds = targets.filter((t) => !t.variantId).map((t) => t.productId);
  const variantIds = targets.flatMap((t) => (t.variantId ? [t.variantId] : []));
  const rows: StockRow[] = [];

  if (productIds.length > 0) {
    await tx.$queryRaw`
      SELECT "id" FROM "OutletProduct"
      WHERE "outletId" = ${outletId}::uuid AND "productId" = ANY(${productIds}::uuid[])
      ORDER BY "id" FOR UPDATE`;
    const found = await tx.outletProduct.findMany({
      where: { outletId, productId: { in: productIds } },
      select: { ...rowSelect, productId: true },
    });
    rows.push(...found.map((r) => ({ ...r, variantId: null })));
  }
  if (variantIds.length > 0) {
    await tx.$queryRaw`
      SELECT "id" FROM "OutletProductVariant"
      WHERE "outletId" = ${outletId}::uuid AND "variantId" = ANY(${variantIds}::uuid[])
      ORDER BY "id" FOR UPDATE`;
    const found = await tx.outletProductVariant.findMany({
      where: { outletId, variantId: { in: variantIds } },
      select: { ...rowSelect, variantId: true, variant: { select: { productId: true } } },
    });
    rows.push(...found.map(({ variant, ...r }) => ({ ...r, productId: variant.productId })));
  }
  return rows;
};

export const updateStockRow = (
  tx: Tx,
  row: StockRow,
  data: { stockQty?: number; trackStock?: boolean; lowStockThreshold?: number | null },
): Promise<unknown> =>
  row.variantId
    ? tx.outletProductVariant.update({ where: { id: row.id }, data, select: { id: true } })
    : tx.outletProduct.update({ where: { id: row.id }, data, select: { id: true } });

export const createMovements = (tx: Tx, data: Prisma.StockMovementCreateManyInput[]) =>
  tx.stockMovement.createMany({ data });

export const findItemNames = async ({ productId, variantId }: StockTarget) => {
  const [product, variant] = await Promise.all([
    prisma.product.findUnique({ where: { id: productId }, select: { name: true } }),
    variantId
      ? prisma.productVariant.findUnique({ where: { id: variantId }, select: { name: true } })
      : null,
  ]);
  return { productName: product?.name ?? "", variantName: variant?.name ?? null };
};

export const countActiveVariants = (tx: Tx, productId: string) =>
  tx.productVariant.count({ where: { productId, active: true } });

// Item order yang stoknya masih terpotong. Item yang ditandai dapur "tidak tersedia" tidak
// ikut: barangnya memang tidak ada, jadi tidak ada yang dikembalikan.
export const findHeldItems = (tx: Tx, orderId: string, itemIds?: string[]) =>
  tx.orderItem.findMany({
    where: {
      orderId,
      stockHeld: { gt: 0 },
      unavailableAt: null,
      ...(itemIds ? { id: { in: itemIds } } : {}),
    },
    select: { id: true, productId: true, variantId: true, stockHeld: true },
  });

export const clearHeldItems = (tx: Tx, itemIds: string[]) =>
  tx.orderItem.updateMany({ where: { id: { in: itemIds } }, data: { stockHeld: 0 } });

export const findOutletStock = (businessId: string, outletId: string) =>
  prisma.product.findMany({
    where: { businessId, active: true, outletPrices: { some: { outletId, active: true } } },
    orderBy: { name: "asc" },
    select: {
      id: true,
      name: true,
      sku: true,
      outletPrices: { where: { outletId }, select: rowSelect },
      _count: { select: { variants: { where: { active: true } } } },
      variants: {
        where: { active: true, outletPrices: { some: { outletId, active: true } } },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
        select: {
          id: true,
          name: true,
          sku: true,
          outletPrices: { where: { outletId }, select: rowSelect },
        },
      },
    },
  });

export const findMovements = async (outletId: string, query: ListMovementsQuery) => {
  const where: Prisma.StockMovementWhereInput = {
    outletId,
    ...(query.productId ? { productId: query.productId } : {}),
    ...(query.variantId ? { variantId: query.variantId } : {}),
    ...(query.type ? { type: query.type } : {}),
    ...(query.from || query.to
      ? {
          createdAt: {
            ...(query.from ? { gte: new Date(query.from) } : {}),
            ...(query.to ? { lt: new Date(query.to) } : {}),
          },
        }
      : {}),
  };
  const [items, total] = await prisma.$transaction([
    prisma.stockMovement.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        type: true,
        quantity: true,
        balanceAfter: true,
        reason: true,
        createdAt: true,
        product: { select: { id: true, name: true } },
        variant: { select: { id: true, name: true } },
        order: { select: { id: true, orderNumber: true } },
        createdBy: { select: { id: true, name: true } },
      },
      ...toSkipTake(query),
    }),
    prisma.stockMovement.count({ where }),
  ]);
  return { items, total };
};
