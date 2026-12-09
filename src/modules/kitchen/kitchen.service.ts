import { prisma } from "../../config/prisma";
import type { Prisma } from "../../generated/prisma/client";
import type {
  KitchenTicketItemStatus,
  KitchenTicketStatus,
} from "../../generated/prisma/enums";
import {
  businessDate,
  formatCounterNumber,
  nextCounter,
} from "../../lib/counter";
import { HttpError, notFoundError } from "../../lib/errors";
import { ensureFound } from "../../lib/tenant-guard";
import type { ListTicketsQuery } from "./kitchen.schema";
import * as repo from "./kitchen.repository";
import { logger } from "../../lib/logger";
import { emitToCashier, emitToKitchen, isRealtimeEnabled } from "../../realtime/socket";
import { writeAudit, type AuditMeta } from "../../lib/audit";
import { markSoldOutToday, publishSoldOut } from "../catalog/catalog.service";

type Tx = Prisma.TransactionClient;

// ---------------------------------------------------------------------------
// Dipanggil modul lain (selalu di dalam transaction pemanggil)
// ---------------------------------------------------------------------------

// Order masuk dapur: buat 1 tiket berisi semua item order.
// Idempotent: kalau order sudah punya tiket, tidak membuat lagi.
export const createTicketForOrder = async (
  tx: Tx,
  outletId: string,
  orderId: string,
) => {
  if ((await repo.countTicketsForOrder(tx, orderId)) > 0) return null;
  return createTicket(tx, outletId, orderId, await repo.findOrderItems(tx, orderId));
};

// Item tambahan untuk order yang sudah di dapur (open bill): tiket BARU berisi item itu saja,
// supaya dapur melihatnya sebagai pesanan tambahan.
export const createTicketForItems = async (
  tx: Tx,
  outletId: string,
  orderId: string,
  orderItemIds: string[],
) => createTicket(tx, outletId, orderId, await repo.findOrderItems(tx, orderId, orderItemIds));

const createTicket = async (
  tx: Tx,
  outletId: string,
  orderId: string,
  items: { id: string; quantity: number }[],
) => {
  if (items.length === 0) return null;
  const date = businessDate(await repo.findOutletTimezone(tx, outletId));
  const n = await nextCounter(tx, outletId, "KITCHEN_TICKET", date);

  return repo.createTicket(tx, {
    outletId,
    orderId,
    ticketNumber: formatCounterNumber("KITCHEN_TICKET", date, n),
    items: {
      create: items.map((i) => ({ orderItemId: i.id, quantity: i.quantity })),
    },
  });
};

// Order dibatalkan / di-refund: tiket yang belum selesai ikut dibatalkan.
export const cancelTicketsForOrder = (tx: Tx, orderId: string) =>
  repo.cancelOpenTickets(tx, orderId);

// Order disajikan / selesai: tiket READY keluar dari daftar aktif layar dapur.
// Panggil publishOrderTickets setelah commit supaya layar dapur langsung tahu.
export const releaseReadyTickets = (tx: Tx, orderId: string) =>
  repo.touchReadyTickets(tx, orderId);

// Sebagian item order dibatalkan (refund tunai): item tiketnya yang belum selesai
// ikut CANCELLED, lalu status tiket & order dihitung ulang.
export const cancelTicketItemsForOrderItems = async (
  tx: Tx,
  orderId: string,
  orderItemIds: string[],
) => {
  const ticketIds = await repo.cancelTicketItemsForOrderItems(tx, orderItemIds);
  for (const ticketId of ticketIds) await syncTicketAndOrder(tx, ticketId, orderId);
};

// ---------------------------------------------------------------------------
// Realtime: kirim tiket terbaru ke layar dapur.
// Dipanggil SETELAH transaction commit, supaya client tidak menerima data
// yang ternyata di-rollback. Gagal kirim tidak boleh menggagalkan request.
// ---------------------------------------------------------------------------

type TicketPayload = NonNullable<Awaited<ReturnType<typeof repo.findTicket>>>;

const publishTicket = (ticket: TicketPayload) => emitToKitchen(ticket.outletId, "kitchen:ticket", ticket);

export const publishOrderTickets = async (outletId: string, orderId: string) => {
  if (!isRealtimeEnabled()) return;
  try {
    const tickets = await repo.findTicketsForOrder(prisma, outletId, orderId);
    tickets.forEach(publishTicket);
  } catch (err) {
    logger.warn({ err, orderId }, "realtime: gagal mengirim tiket");
  }
};

// ---------------------------------------------------------------------------
// Aturan status
// ---------------------------------------------------------------------------

// Item hanya bisa maju. PENDING boleh langsung READY (mis. minuman cepat).
const ITEM_FLOW: Record<KitchenTicketItemStatus, KitchenTicketItemStatus[]> = {
  PENDING: ["IN_PROGRESS", "READY"],
  IN_PROGRESS: ["READY"],
  READY: [],
  CANCELLED: [],
};

// Status tiket diturunkan dari status item-itemnya (item CANCELLED diabaikan).
export const deriveTicketStatus = (
  itemStatuses: KitchenTicketItemStatus[],
): KitchenTicketStatus => {
  const live = itemStatuses.filter((s) => s !== "CANCELLED");
  if (live.length === 0) return "CANCELLED";
  if (live.every((s) => s === "READY")) return "READY";
  if (live.every((s) => s === "PENDING")) return "PENDING";
  return "IN_PROGRESS";
};

// Setelah item berubah: hitung ulang status tiket, lalu majukan status order.
//   tiket mulai dimasak       → order PLACED         → IN_PREPARATION
//   semua tiket order READY   → order IN_PREPARATION → READY
const syncTicketAndOrder = async (
  tx: Tx,
  ticketId: string,
  orderId: string,
) => {
  const status = deriveTicketStatus(await repo.findItemStatuses(tx, ticketId));
  await repo.updateTicket(tx, ticketId, {
    status,
    completedAt: status === "READY" ? new Date() : null,
  });

  if (status === "IN_PROGRESS" || status === "READY") {
    await repo.advanceOrder(tx, orderId, ["PLACED"], "IN_PREPARATION");
  }

  const live = (await repo.findTicketStatusesForOrder(tx, orderId)).filter(
    (s) => s !== "CANCELLED",
  );
  if (live.length > 0 && live.every((s) => s === "READY")) {
    await repo.advanceOrder(tx, orderId, ["IN_PREPARATION"], "READY");
  }
};

// ---------------------------------------------------------------------------
// Layar dapur (KDS)
// ---------------------------------------------------------------------------

export const listTickets = (outletId: string, query: ListTicketsQuery) =>
  repo.findTickets(outletId, query);

// Ubah status satu item (itemId diisi) atau semua item tiket (itemId kosong).
const changeItems = async (
  outletId: string,
  ticketId: string,
  to: KitchenTicketItemStatus,
  itemId?: string,
) => {
  const ticket = await prisma.$transaction(async (tx) => {
    await repo.lockTicket(tx, ticketId);
    const ticket = ensureFound(await repo.findTicket(tx, outletId, ticketId));

    let targets = ticket.items;
    if (itemId) {
      const item = ticket.items.find((i) => i.id === itemId);
      if (!item) throw notFoundError();
      targets = [item];
    }

    const movable = targets.filter((i) => ITEM_FLOW[i.status].includes(to));
    if (movable.length === 0) {
      const from = itemId ? targets[0]!.status : ticket.status;
      throw new HttpError(
        409,
        "invalid_status_transition",
        { status: [`${from}->${to}`] },
        `Cannot change status to ${to}`,
      );
    }

    await repo.setItemsStatus(
      tx,
      movable.map((i) => i.id),
      to,
    );
    await syncTicketAndOrder(tx, ticket.id, ticket.orderId);
    return ensureFound(await repo.findTicket(tx, outletId, ticketId));
  });
  publishTicket(ticket);
  return ticket;
};

export const updateTicketStatus = (
  outletId: string,
  ticketId: string,
  to: KitchenTicketItemStatus,
) => changeItems(outletId, ticketId, to);

export const updateTicketItemStatus = (
  outletId: string,
  ticketId: string,
  itemId: string,
  to: KitchenTicketItemStatus,
) => changeItems(outletId, ticketId, to, itemId);

// ---------------------------------------------------------------------------
// Item tidak bisa dibuat (bahan habis)
// ---------------------------------------------------------------------------

type KitchenOutlet = { id: string; businessId: string; timezone: string };

// Item tiket → CANCELLED, item order ditandai tidak tersedia (kasir menindaklanjuti:
// ganti menu / refund tunai), dan produknya (atau variannya saja, bila item bervarian)
// otomatis ditandai habis hari ini supaya pelanggan berikutnya tidak bisa memesannya.
export const markTicketItemUnavailable = async (
  outlet: KitchenOutlet,
  ticketId: string,
  itemId: string,
  meta: AuditMeta,
) => {
  const { ticket, soldOut } = await prisma.$transaction(async (tx) => {
    await repo.lockTicket(tx, ticketId);
    const ticket = ensureFound(await repo.findTicket(tx, outlet.id, ticketId));
    const item = ticket.items.find((i) => i.id === itemId);
    if (!item) throw notFoundError();
    if (item.status === "READY" || item.status === "CANCELLED") {
      throw new HttpError(
        409,
        "invalid_status_transition",
        { status: [`${item.status}->UNAVAILABLE`] },
        `Item with status ${item.status} cannot be marked unavailable`,
      );
    }

    await repo.setItemsStatus(tx, [item.id], "CANCELLED");
    const orderItem = await repo.markOrderItemUnavailable(tx, item.orderItemId);
    const soldOut = orderItem.productId
      ? await markSoldOutToday(tx, outlet, {
          productId: orderItem.productId,
          variantId: orderItem.variantId,
        })
      : null;
    await syncTicketAndOrder(tx, ticket.id, ticket.orderId);

    await writeAudit(tx, {
      ...meta,
      action: "kitchen.item-unavailable",
      entity: "OrderItem",
      entityId: orderItem.id,
      businessId: outlet.businessId,
      outletId: outlet.id,
      newValues: {
        orderId: ticket.orderId,
        productName: orderItem.productName,
        productSoldOut: !!soldOut,
      },
    });
    return {
      ticket: ensureFound(await repo.findTicket(tx, outlet.id, ticketId)),
      soldOut,
    };
  });

  // Setelah commit: dapur melihat item batal, kasir diberi tahu untuk menindaklanjuti.
  publishTicket(ticket);
  const item = ticket.items.find((i) => i.id === itemId)!;
  emitToCashier(outlet.id, "cashier:attention", {
    orderId: ticket.order.id,
    orderNumber: ticket.order.orderNumber,
    table: ticket.order.table,
    item: {
      orderItemId: item.orderItemId,
      productName: item.orderItem.productName,
      variantName: item.orderItem.variantName,
      quantity: item.quantity,
    },
    productSoldOut: !!soldOut,
    at: item.orderItem.unavailableAt,
  });
  if (soldOut) publishSoldOut(outlet.id, soldOut);
  return ticket;
};
