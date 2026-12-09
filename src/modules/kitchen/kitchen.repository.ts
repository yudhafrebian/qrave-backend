import { prisma } from "../../config/prisma";
import type { Prisma } from "../../generated/prisma/client";
import type {
  KitchenTicketItemStatus,
  KitchenTicketStatus,
  OrderStatus,
} from "../../generated/prisma/enums";
import type { ListTicketsQuery } from "./kitchen.schema";

// Semua query Prisma modul kitchen ada di sini.
// Pencarian by id SELALU ikut memfilter outletId.
type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

// Bentuk tiket untuk layar dapur: info order + item + modifier.
export const ticketInclude = {
  order: {
    select: {
      id: true,
      orderNumber: true,
      orderType: true,
      source: true,
      status: true,
      customerName: true,
      notes: true,
      table: { select: { id: true, name: true } },
    },
  },
  items: {
    orderBy: { createdAt: "asc" },
    include: {
      orderItem: {
        select: {
          productName: true,
          variantName: true,
          notes: true,
          unavailableAt: true,
          voidedAt: true,
          modifiers: { orderBy: { createdAt: "asc" }, select: { name: true } },
        },
      },
    },
  },
} satisfies Prisma.KitchenTicketInclude;

// ---------------------------------------------------------------------------
// Membuat & membatalkan tiket (dipanggil dari modul order / payment)
// ---------------------------------------------------------------------------

export const findOutletTimezone = async (db: Db, outletId: string) =>
  (
    await db.outlet.findUniqueOrThrow({
      where: { id: outletId },
      select: { timezone: true },
    })
  ).timezone;

export const countTicketsForOrder = (db: Db, orderId: string) =>
  db.kitchenTicket.count({ where: { orderId } });

// Item yang masih harus dibuat: yang sudah dihapus (void) / ditandai tidak tersedia tidak ikut.
// orderItemIds = hanya item tertentu (mis. tambahan open bill).
export const findOrderItems = (db: Db, orderId: string, orderItemIds?: string[]) =>
  db.orderItem.findMany({
    where: {
      orderId,
      voidedAt: null,
      unavailableAt: null,
      ...(orderItemIds ? { id: { in: orderItemIds } } : {}),
    },
    orderBy: { createdAt: "asc" },
    select: { id: true, quantity: true },
  });

export const createTicket = (
  tx: Tx,
  data: Prisma.KitchenTicketUncheckedCreateInput,
) => tx.kitchenTicket.create({ data });

// Tiket yang belum selesai dimasak ikut dibatalkan. Yang sudah READY dibiarkan.
export const cancelOpenTickets = async (tx: Tx, orderId: string) => {
  const open = ["PENDING", "IN_PROGRESS"] satisfies KitchenTicketStatus[];
  await tx.kitchenTicketItem.updateMany({
    where: { kitchenTicket: { orderId }, status: { in: open } },
    data: { status: "CANCELLED" },
  });
  await tx.kitchenTicket.updateMany({
    where: { orderId, status: { in: open } },
    data: { status: "CANCELLED" },
  });
};

// ---------------------------------------------------------------------------
// Layar dapur
// ---------------------------------------------------------------------------

export const findTicketsForOrder = (
  db: Db,
  outletId: string,
  orderId: string,
) =>
  db.kitchenTicket.findMany({
    where: { outletId, orderId },
    include: ticketInclude,
  });

// Order yang sudah sampai ke pelanggan (atau batal): tiket READY-nya tidak perlu
// tampil lagi di layar dapur.
export const ORDER_DONE_STATUSES: OrderStatus[] = ["SERVED", "COMPLETED", "CANCELLED"];

// Tiket aktif: belum selesai dimasak, atau sudah siap tapi belum diambil/disajikan.
// Tanpa syarat kedua, tiket READY menumpuk sepanjang hari dan (karena batas 200,
// urut dari yang terlama) tiket baru tidak terlihat lagi.
const activeTicketsWhere = {
  OR: [
    { status: { in: ["PENDING", "IN_PROGRESS"] } },
    { status: "READY", order: { status: { notIn: ORDER_DONE_STATUSES } } },
  ],
} satisfies Prisma.KitchenTicketWhereInput;

export const findTickets = (outletId: string, query: ListTicketsQuery) =>
  prisma.kitchenTicket.findMany({
    where: {
      outletId,
      ...(query.updatedSince
        ? { updatedAt: { gt: new Date(query.updatedSince) } }
        : query.status
          ? { status: query.status }
          : activeTicketsWhere),
    },
    orderBy: { sentAt: "asc" },
    take: 200,
    include: ticketInclude,
  });

export const findTicket = (db: Db, outletId: string, ticketId: string) =>
  db.kitchenTicket.findFirst({
    where: { id: ticketId, outletId },
    include: ticketInclude,
  });

// Order disajikan / selesai: tiket READY-nya ditandai berubah supaya polling
// updatedSince ikut menerimanya (layar dapur lalu menghapusnya).
export const touchReadyTickets = (tx: Tx, orderId: string) =>
  tx.kitchenTicket.updateMany({
    where: { orderId, status: "READY" },
    data: { updatedAt: new Date() },
  });

// Kunci row tiket: dua koki yang menekan tombol bersamaan antre di sini.
export const lockTicket = (tx: Tx, ticketId: string) =>
  tx.$queryRaw`SELECT "id" FROM "KitchenTicket" WHERE "id" = ${ticketId}::uuid FOR UPDATE`;

export const setItemsStatus = (
  tx: Tx,
  itemIds: string[],
  status: KitchenTicketItemStatus,
) =>
  tx.kitchenTicketItem.updateMany({
    where: { id: { in: itemIds } },
    data: { status },
  });

export const findItemStatuses = async (db: Db, ticketId: string) =>
  (
    await db.kitchenTicketItem.findMany({
      where: { kitchenTicketId: ticketId },
      select: { status: true },
    })
  ).map((i) => i.status);

export const updateTicket = (
  tx: Tx,
  ticketId: string,
  data: Prisma.KitchenTicketUncheckedUpdateInput,
) => tx.kitchenTicket.update({ where: { id: ticketId }, data });

export const findTicketStatusesForOrder = async (db: Db, orderId: string) =>
  (
    await db.kitchenTicket.findMany({
      where: { orderId },
      select: { status: true },
    })
  ).map((t) => t.status);

// Majukan status order HANYA bila status saat ini salah satu dari `from`.
export const advanceOrder = (
  tx: Tx,
  orderId: string,
  from: OrderStatus[],
  to: OrderStatus,
) =>
  tx.order.updateMany({
    where: { id: orderId, status: { in: from } },
    data: { status: to },
  });

// Dapur: item tidak bisa dibuat. Mengembalikan productId untuk menandai produk habis.
export const markOrderItemUnavailable = (tx: Tx, orderItemId: string) =>
  tx.orderItem.update({
    where: { id: orderItemId },
    data: { unavailableAt: new Date() },
    select: { id: true, productId: true, variantId: true, productName: true },
  });

// Item order dibatalkan (refund tunai): item tiketnya yang belum selesai ikut batal.
// Mengembalikan id tiket yang berubah supaya statusnya dihitung ulang.
export const cancelTicketItemsForOrderItems = async (
  tx: Tx,
  orderItemIds: string[],
) => {
  const items = await tx.kitchenTicketItem.findMany({
    where: {
      orderItemId: { in: orderItemIds },
      status: { in: ["PENDING", "IN_PROGRESS"] },
    },
    select: { id: true, kitchenTicketId: true },
  });
  await tx.kitchenTicketItem.updateMany({
    where: { id: { in: items.map((i) => i.id) } },
    data: { status: "CANCELLED" },
  });
  return [...new Set(items.map((i) => i.kitchenTicketId))];
};
