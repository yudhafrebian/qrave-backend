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
        select: { price: true, soldOutDate: true, trackStock: true, stockQty: true },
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
            select: { price: true, soldOutDate: true, trackStock: true, stockQty: true },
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
    // Catatan internal stok, tidak perlu di respons.
    omit: { stockHeld: true },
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
    // Daftar "perlu ditindaklanjuti" tidak memuat order batal (sudah selesai ditangani).
    ...(query.status
      ? { status: query.status }
      : query.needsAttention
        ? { status: { not: "CANCELLED" as const } }
        : {}),
    ...(query.tableId ? { tableId: query.tableId } : {}),
    ...(query.search
      ? { orderNumber: { contains: query.search, mode: "insensitive" as const } }
      : {}),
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
  const [rows, total] = await prisma.$transaction([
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
      },
      ...toSkipTake(query),
    }),
    prisma.order.count({ where }),
  ]);

  // Jumlah item dihitung terpisah untuk order di halaman ini saja. `_count` di
  // findMany di atas membuat Prisma menghitung SELURUH tabel OrderItem (semua
  // usaha) di setiap request, jadi makin lambat seiring data bertambah.
  const counts = await prisma.orderItem.groupBy({
    by: ["orderId"],
    where: { orderId: { in: rows.map((r) => r.id) } },
    _count: { _all: true },
  });
  const countByOrder = new Map(counts.map((c) => [c.orderId, c._count._all]));
  const items = rows.map((r) => ({ ...r, _count: { items: countByOrder.get(r.id) ?? 0 } }));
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

// ---------------------------------------------------------------------------
// Hapus item dari order yang belum dibayar
// ---------------------------------------------------------------------------

export const lockOrder = (tx: Tx, orderId: string) =>
  tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId}::uuid FOR UPDATE`;

export const findOrderForVoid = (db: Db, outletId: string, orderId: string) =>
  db.order.findFirst({
    where: { id: orderId, outletId },
    select: {
      id: true,
      status: true,
      total: true,
      subtotal: true,
      discountAmount: true,
      discountType: true,
      discountRate: true,
      taxMode: true,
      taxRate: true,
      serviceChargeMode: true,
      serviceChargeRate: true,
      items: {
        orderBy: { createdAt: "asc" },
        select: { id: true, quantity: true, unitPrice: true, voidedAt: true },
      },
      _count: { select: { payments: { where: { status: "PAID" } } } },
    },
  });

export const voidOrderItems = (tx: Tx, orderItemIds: string[], at: Date) =>
  tx.orderItem.updateMany({
    where: { id: { in: orderItemIds }, voidedAt: null },
    data: { voidedAt: at },
  });

export const updateOrderTotals = (
  tx: Tx,
  orderId: string,
  data: Pick<
    Prisma.OrderUncheckedUpdateInput,
    "subtotal" | "discountAmount" | "taxAmount" | "serviceChargeAmount" | "total"
  >,
) => tx.order.update({ where: { id: orderId }, data });

// ---------------------------------------------------------------------------
// Tambah item (open bill) & diskon manual
// ---------------------------------------------------------------------------

export const createOrderItem = (
  tx: Tx,
  data: Prisma.OrderItemUncheckedCreateInput,
) =>
  tx.orderItem.create({
    data,
    select: { id: true, quantity: true, unitPrice: true, voidedAt: true },
  });

// Order yang sudah siap / disajikan mendapat item baru → kembali "sedang dibuat".
export const reopenOrderForKitchen = (tx: Tx, orderId: string) =>
  tx.order.updateMany({
    where: { id: orderId, status: { in: ["READY", "SERVED"] } },
    data: { status: "IN_PREPARATION" },
  });

export const updateOrderDiscount = (
  tx: Tx,
  orderId: string,
  data: Pick<
    Prisma.OrderUncheckedUpdateInput,
    | "discountType"
    | "discountRate"
    | "discountReason"
    | "discountedById"
    | "subtotal"
    | "discountAmount"
    | "taxAmount"
    | "serviceChargeAmount"
    | "total"
  >,
) => tx.order.update({ where: { id: orderId }, data });

// ---------------------------------------------------------------------------
// Order QR yang ditinggal tanpa dibayar
// ---------------------------------------------------------------------------

const OPEN_OR_PAID = ["PENDING", "PAID"] as const;

// Hanya order yang menahan stok; order lain dibiarkan (kasir bisa membatalkannya sendiri).
// updatedAt = aktivitas terakhir pada order (dibuat / item ditambah).
export const findAbandonedOrders = (idleSince: Date, now: Date, take: number) =>
  prisma.order.findMany({
    where: {
      status: "PENDING_PAYMENT",
      source: "QR",
      updatedAt: { lt: idleSince },
      items: { some: { stockHeld: { gt: 0 } } },
      // Checkout online masih berlaku → pelanggan mungkin sedang membayar.
      payments: {
        none: { OR: [{ status: "PAID" }, { status: "PENDING", expiresAt: { gt: now } }] },
      },
    },
    orderBy: { updatedAt: "asc" },
    take,
    select: {
      id: true,
      total: true,
      outlet: { select: { id: true, businessId: true, timezone: true } },
    },
  });

export const isStillAbandoned = async (tx: Tx, orderId: string, idleSince: Date) =>
  (await tx.order.count({
    where: {
      id: orderId,
      status: "PENDING_PAYMENT",
      updatedAt: { lt: idleSince },
      payments: { none: { status: { in: [...OPEN_OR_PAID] } } },
    },
  })) > 0;
