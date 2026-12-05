import { prisma } from "../../config/prisma";
import type { Prisma } from "../../generated/prisma/client";
import type { OrderStatus } from "../../generated/prisma/enums";
import { toSkipTake } from "../../lib/pagination";
import type { ListOrdersQuery } from "./order.schema";

// Semua query Prisma modul order ada di sini.
// Pencarian by id SELALU ikut memfilter outletId.
type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

// ---------------------------------------------------------------------------
// Data katalog untuk membangun order
// ---------------------------------------------------------------------------

// Produk yang SAAT INI bisa dijual di outlet (aturan sama dengan menu P2).
export const findSellableProducts = (
  db: Db,
  businessId: string,
  outletId: string,
  productIds: string[],
) =>
  db.product.findMany({
    where: {
      id: { in: productIds },
      businessId,
      active: true,
      outletPrices: { some: { outletId, active: true } },
      OR: [{ categoryId: null }, { category: { active: true } }],
    },
    select: {
      id: true,
      name: true,
      outletPrices: {
        where: { outletId },
        select: { price: true, soldOutDate: true },
      },
      _count: { select: { variants: { where: { active: true } } } },
      variants: {
        where: {
          active: true,
          outletPrices: { some: { outletId, active: true } },
        },
        select: {
          id: true,
          name: true,
          outletPrices: {
            where: { outletId },
            select: { price: true, soldOutDate: true },
          },
        },
      },
      modifierGroups: {
        where: { modifierGroup: { active: true } },
        select: {
          modifierGroup: {
            select: {
              id: true,
              name: true,
              minSelection: true,
              maxSelection: true,
              options: {
                where: { active: true },
                select: { id: true, name: true, priceAdjustment: true },
              },
            },
          },
        },
      },
    },
  });

export type SellableProduct = Awaited<
  ReturnType<typeof findSellableProducts>
>[number];

export const findActiveTable = (db: Db, outletId: string, tableId: string) =>
  db.restaurantTable.findFirst({
    where: { id: tableId, outletId, active: true },
    select: { id: true },
  });

// ---------------------------------------------------------------------------
// Order
// ---------------------------------------------------------------------------

export const orderDetailInclude = {
  table: { select: { id: true, name: true } },
  createdBy: { select: { id: true, name: true } },
  items: {
    orderBy: { createdAt: "asc" },
    include: { modifiers: { orderBy: { createdAt: "asc" } } },
  },
  payments: {
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      method: true,
      status: true,
      amount: true,
      paidAt: true,
      provider: true,
    },
  },
} satisfies Prisma.OrderInclude;

export const createOrder = (tx: Tx, data: Prisma.OrderUncheckedCreateInput) =>
  tx.order.create({ data, include: orderDetailInclude });

export const findOrderById = (db: Db, outletId: string, orderId: string) =>
  db.order.findFirst({
    where: { id: orderId, outletId },
    include: orderDetailInclude,
  });

export const findOrders = async (outletId: string, query: ListOrdersQuery) => {
  const where: Prisma.OrderWhereInput = {
    outletId,
    ...(query.status ? { status: query.status } : {}),
    ...(query.tableId ? { tableId: query.tableId } : {}),
    ...(query.needsAttention !== undefined
      ? {
          items: query.needsAttention
            ? { some: { unavailableAt: { not: null }, voidedAt: null } }
            : { none: { unavailableAt: { not: null }, voidedAt: null } },
        }
      : {}),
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
    prisma.order.findMany({
      where,
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        orderNumber: true,
        orderType: true,
        source: true,
        status: true,
        customerName: true,
        total: true,
        createdAt: true,
        table: { select: { id: true, name: true } },
        _count: { select: { items: true } },
      },
      ...toSkipTake(query),
    }),
    prisma.order.count({ where }),
  ]);
  return { items, total };
};

// Ubah status HANYA jika status saat ini masih `from` (optimistic lock).
// Hasil count 0 = sudah diubah request lain.
export const updateOrderStatus = (
  tx: Tx,
  orderId: string,
  from: OrderStatus,
  to: OrderStatus,
) =>
  tx.order.updateMany({
    where: { id: orderId, status: from },
    data: { status: to },
  });

export const countPaidPayments = (db: Db, orderId: string) =>
  db.payment.count({ where: { orderId, status: "PAID" } });
