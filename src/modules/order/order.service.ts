import { prisma } from "../../config/prisma";
import type { Prisma } from "../../generated/prisma/client";
import type {
  OrderSource,
  OrderStatus,
  OrderType,
} from "../../generated/prisma/enums";
import { writeAudit, type AuditMeta } from "../../lib/audit";
import {
  businessDate,
  formatCounterNumber,
  nextCounter,
} from "../../lib/counter";
import { HttpError, notFoundError } from "../../lib/errors";
import {
  claimIdempotencyKey,
  findStoredResponse,
  saveIdempotentResponse,
  type Idempotency,
} from "../../lib/idempotency";
import { money, type Money } from "../../lib/money";
import { paginated } from "../../lib/pagination";
import { env } from "../../config/env";
import { logger } from "../../lib/logger";
import { isSoldOut, isSoldOutToday } from "../../lib/sold-out";
import { ensureFound } from "../../lib/tenant-guard";
import { getActiveChargeSetting } from "../outlet/outlet.service";
import { resolvePublicTable } from "../table/table.service";
import {
  priceLine,
  priceOrder,
  repriceOrder,
  type PricingLine,
} from "./order.pricing";
import type {
  AddItemsInput,
  DiscountInput,
  CreatePosOrderInput,
  CreateQrOrderInput,
  ListOrdersQuery,
  OrderItemInput,
  VoidItemsInput,
} from "./order.schema";
import {
  CANCEL_NEEDS_MANAGER,
  CANCELLABLE,
  canTransition,
} from "./order.status";
import {
  cancelTicketItemsForOrderItems,
  cancelTicketsForOrder,
  createTicketForItems,
  createTicketForOrder,
  publishOrderTickets,
  releaseReadyTickets,
} from "../kitchen/kitchen.service";
import { emitToCashier } from "../../realtime/socket";
import * as repo from "./order.repository";
import {
  cancelAtGateway,
  closePendingOnlinePayments,
  syncPendingOnlinePayments,
} from "../payment/payment.service";
import {
  publishStockEvents,
  recordSale,
  reserveStock,
  returnOrderStock,
  type StockEvents,
} from "../stock/stock.service";

type Tx = Prisma.TransactionClient;

// Outlet yang sedang diakses (dari req.outlet, atau dari meja QR).
export type OutletCtx = { id: string; businessId: string; timezone: string };

// ---------------------------------------------------------------------------
// Membangun baris order dari katalog (validasi + snapshot)
// ---------------------------------------------------------------------------

type LineDraft = {
  productId: string;
  variantId: string | null;
  productName: string;
  variantName: string | null;
  quantity: number;
  // Stok barang ini dihitung (dari produk, atau dari varian bila bervarian).
  trackStock: boolean;
  notes: string | null;
  modifiers: { id: string; name: string; priceAdjustment: Money }[];
  pricing: PricingLine;
};

// Semua kesalahan item dikumpulkan dulu, lalu dilempar sekaligus (400),
// supaya client bisa menandai semua baris yang bermasalah dalam satu respons.
const buildLines = (
  products: repo.SellableProduct[],
  items: OrderItemInput[],
  timezone: string,
): LineDraft[] => {
  const byId = new Map(products.map((p) => [p.id, p]));
  const errors: Record<string, string[]> = {};
  const fail = (path: string, message: string) =>
    (errors[path] ??= []).push(message);

  const drafts = items.map((item, i): LineDraft | null => {
    const product = byId.get(item.productId);
    if (!product) {
      fail(`items.${i}.productId`, "not_available");
      return null;
    }
    if (isSoldOutToday(product.outletPrices[0]?.soldOutDate, timezone)) {
      fail(`items.${i}.productId`, "sold_out");
      return null;
    }

    // Harga dasar: varian (absolut) bila produk punya varian, selain itu harga produk.
    let basePrice: Money;
    let trackStock: boolean;
    let variant: { id: string; name: string } | null = null;
    if (product._count.variants > 0) {
      const found = product.variants.find((v) => v.id === item.variantId);
      if (!item.variantId || !found) {
        fail(
          `items.${i}.variantId`,
          item.variantId ? "not_available" : "required",
        );
        return null;
      }
      if (isSoldOut(found.outletPrices[0]!, timezone)) {
        fail(`items.${i}.variantId`, "sold_out");
        return null;
      }
      variant = found;
      basePrice = found.outletPrices[0]!.price;
      trackStock = found.outletPrices[0]!.trackStock;
    } else {
      if (item.variantId) {
        fail(`items.${i}.variantId`, "not_allowed");
        return null;
      }
      if (isSoldOut(product.outletPrices[0]!, timezone)) {
        fail(`items.${i}.productId`, "sold_out");
        return null;
      }
      basePrice = product.outletPrices[0]!.price;
      trackStock = product.outletPrices[0]!.trackStock;
    }

    // Modifier: opsi harus milik group yang terpasang di produk; jumlah pilihan per group sesuai min/max.
    const groups = product.modifierGroups
      .map((pm) => pm.modifierGroup)
      .filter((g) => g.options.length > 0);
    const optionsById = new Map(
      groups.flatMap((g) =>
        g.options.map((o) => [o.id, { ...o, groupId: g.id }]),
      ),
    );
    const chosen = item.modifierOptionIds.flatMap((optionId) => {
      const option = optionsById.get(optionId);
      if (!option)
        fail(
          `items.${i}.modifierOptionIds`,
          `option_not_available:${optionId}`,
        );
      return option ? [option] : [];
    });
    for (const group of groups) {
      const count = chosen.filter((o) => o.groupId === group.id).length;
      if (count < group.minSelection || count > group.maxSelection) {
        fail(
          `items.${i}.modifierOptionIds`,
          `selection_out_of_range:${group.name}:${group.minSelection}-${group.maxSelection}`,
        );
      }
    }

    return {
      productId: product.id,
      variantId: variant?.id ?? null,
      // Snapshot nama supaya histori tidak berubah bila katalog diubah.
      productName: product.name,
      variantName: variant?.name ?? null,
      quantity: item.quantity,
      trackStock,
      notes: item.notes ?? null,
      modifiers: chosen.map((o) => ({
        id: o.id,
        name: o.name,
        priceAdjustment: o.priceAdjustment,
      })),
      pricing: {
        basePrice,
        quantity: item.quantity,
        modifierPrices: chosen.map((o) => o.priceAdjustment),
      },
    };
  });

  if (Object.keys(errors).length > 0) {
    throw new HttpError(
      400,
      "invalid_order_items",
      errors,
      "Some items cannot be ordered",
    );
  }
  return drafts as LineDraft[];
};

// Data OrderItem (+ modifier) dari satu baris; harga dari pricing engine.
const itemCreateData = (
  d: LineDraft,
  line: { unitPrice: Money; subtotal: Money },
  stockHeld: number,
) => ({
  productId: d.productId,
  variantId: d.variantId,
  productName: d.productName,
  variantName: d.variantName,
  quantity: d.quantity,
  unitPrice: line.unitPrice,
  subtotal: line.subtotal,
  stockHeld,
  notes: d.notes,
  modifiers: {
    create: d.modifiers.map((m) => ({
      modifierOptionId: m.id,
      name: m.name,
      priceAdjustment: m.priceAdjustment,
      quantity: 1,
    })),
  },
});

// ---------------------------------------------------------------------------
// Membuat order (dipakai POS & QR)
// ---------------------------------------------------------------------------

type CreateOrderInput = {
  outlet: OutletCtx;
  orderType: OrderType;
  source: OrderSource;
  status: OrderStatus;
  tableId: string | null;
  createdById: string | null;
  customerName?: string | undefined;
  notes?: string | undefined;
  items: OrderItemInput[];
};

type CreatedOrder = Awaited<ReturnType<typeof repo.createOrder>>;

const createOrder = async (
  input: CreateOrderInput,
  meta: AuditMeta,
  idem: Idempotency | null,
): Promise<CreatedOrder> => {
  const result = await prisma.$transaction(async (tx) => {
    const stored = await claimIdempotencyKey<CreatedOrder>(tx, idem);
    if (stored) return { order: stored, replayed: true, stockEvents: null };
    const { outlet } = input;

    // 1. Validasi item terhadap katalog yang dijual di outlet.
    const productIds = [...new Set(input.items.map((i) => i.productId))];
    const products = await repo.findSellableProducts(
      tx,
      outlet.businessId,
      outlet.id,
      productIds,
    );
    const drafts = buildLines(products, input.items, input.outlet.timezone);
    // Stok dipotong sejak order dibuat (bukan saat lunas), supaya pelanggan tidak membayar
    // barang yang sudah habis. Ditolak 400 bila tidak cukup.
    const stock = await reserveStock(tx, outlet, drafts);

    // 2. Snapshot pajak & service charge yang berlaku sekarang.
    const charge = await getActiveChargeSetting(tx, outlet.id);
    const taxMode = charge?.taxMode ?? "NONE";
    const serviceChargeMode = charge?.serviceChargeMode ?? "NONE";
    const priced = priceOrder({
      lines: drafts.map((d) => d.pricing),
      tax: { mode: taxMode, rate: charge?.taxRate ?? 0 },
      serviceCharge: {
        mode: serviceChargeMode,
        rate: charge?.serviceChargeRate ?? 0,
      },
    });

    // 3. Nomor order per outlet per hari bisnis.
    const date = businessDate(outlet.timezone);
    const orderNumber = formatCounterNumber(
      "ORDER",
      date,
      await nextCounter(tx, outlet.id, "ORDER", date),
    );

    // 4. Simpan order + item + modifier (semua snapshot).
    const order = await repo.createOrder(tx, {
      outletId: outlet.id,
      tableId: input.tableId,
      createdById: input.createdById,
      orderNumber,
      orderType: input.orderType,
      source: input.source,
      status: input.status,
      customerName: input.customerName ?? null,
      notes: input.notes ?? null,
      subtotal: priced.subtotal,
      taxMode,
      taxName: charge?.taxName ?? null,
      taxRate: charge?.taxRate ?? 0,
      taxAmount: priced.taxAmount,
      serviceChargeMode,
      serviceChargeName: charge?.serviceChargeName ?? null,
      serviceChargeRate: charge?.serviceChargeRate ?? 0,
      serviceChargeAmount: priced.serviceChargeAmount,
      discountAmount: priced.discountAmount,
      total: priced.total,
      items: {
        create: drafts.map((d, i) => itemCreateData(d, priced.lines[i]!, stock.held[i]!)),
      },
    });

    await recordSale(tx, outlet.id, stock, { orderId: order.id, userId: meta.userId });

    // Order POS langsung PLACED → langsung masuk dapur.
    if (input.status === "PLACED")
      await createTicketForOrder(tx, outlet.id, order.id);

    await writeAudit(tx, {
      ...meta,
      action: "order.create",
      entity: "Order",
      entityId: order.id,
      businessId: outlet.businessId,
      outletId: outlet.id,
      newValues: {
        orderNumber,
        source: input.source,
        status: input.status,
        total: order.total,
      },
    });
    await saveIdempotentResponse(tx, idem, order);
    return { order, replayed: false, stockEvents: stock.events };
  });

  // Request ulang: tiket sudah dikirim saat request pertama.
  if (result.replayed) return result.order;
  // Setelah commit: kirim tiket baru ke layar dapur, dan barang yang baru saja habis ke kasir.
  if (result.stockEvents) await publishStockEvents(input.outlet, result.stockEvents);
  if (result.order.status === "PLACED")
    await publishOrderTickets(input.outlet.id, result.order.id);
  return result.order;
};

// Kasir / POS: langsung PLACED (bayar belakangan).
export const createPosOrder = async (
  outlet: OutletCtx,
  userId: string,
  input: CreatePosOrderInput,
  meta: AuditMeta,
  idem: Idempotency | null = null,
) => {
  const stored = await findStoredResponse<CreatedOrder>(idem);
  if (stored) return stored;
  if (input.tableId) {
    const table = await repo.findActiveTable(prisma, outlet.id, input.tableId);
    if (!table) {
      throw new HttpError(
        400,
        "invalid_reference",
        { tableId: [input.tableId] },
        "Table not found",
      );
    }
  }
  return createOrder(
    {
      outlet,
      orderType: input.orderType,
      source: "POS",
      status: "PLACED",
      tableId: input.tableId ?? null,
      createdById: userId,
      customerName: input.customerName,
      notes: input.notes,
      items: input.items,
    },
    meta,
    idem,
  );
};

// Pelanggan via QR meja: PENDING_PAYMENT, baru masuk dapur setelah bayar (P5).
export const createQrOrder = async (
  qrToken: string,
  input: CreateQrOrderInput,
  meta: AuditMeta,
  idem: Idempotency | null = null,
) => {
  const stored = await findStoredResponse<CreatedOrder>(idem);
  if (stored) return stored;
  const table = await resolvePublicTable(qrToken);
  return createOrder(
    {
      outlet: {
        id: table.outlet.id,
        businessId: table.outlet.businessId,
        timezone: table.outlet.timezone,
      },
      orderType: "DINE_IN",
      source: "QR",
      status: "PENDING_PAYMENT",
      tableId: table.id,
      createdById: null,
      customerName: input.customerName,
      notes: input.notes,
      items: input.items,
    },
    meta,
    idem,
  );
};

// ---------------------------------------------------------------------------
// Membaca order
// ---------------------------------------------------------------------------

export const listOrders = async (outletId: string, query: ListOrdersQuery) => {
  const { items, total } = await repo.findOrders(outletId, query);
  return paginated(items, total, query);
};

export const getOrder = async (outletId: string, orderId: string) =>
  ensureFound(await repo.findOrderById(prisma, outletId, orderId));

// Pelanggan melihat order miliknya: harus cocok dengan meja dari token QR.
export const getPublicOrder = async (qrToken: string, orderId: string) => {
  const table = await resolvePublicTable(qrToken);
  const order = await repo.findOrderById(prisma, table.outlet.id, orderId);
  if (!order || order.tableId !== table.id) throw notFoundError();
  const { createdBy: _createdBy, ...publicOrder } = order;
  return publicOrder;
};

// ---------------------------------------------------------------------------
// Status & pembatalan
// ---------------------------------------------------------------------------

const invalidTransition = (from: OrderStatus, to: OrderStatus) =>
  new HttpError(
    409,
    "invalid_status_transition",
    { status: [`${from}->${to}`] },
    `Cannot change status from ${from} to ${to}`,
  );

const setStatus = async (
  tx: Tx,
  orderId: string,
  from: OrderStatus,
  to: OrderStatus,
) => {
  const { count } = await repo.updateOrderStatus(tx, orderId, from, to);
  // 0 = status sudah diubah request lain di antara baca & tulis.
  if (count === 0)
    throw new HttpError(
      409,
      "conflict",
      undefined,
      "Order was changed by another request, reload and retry",
    );
};

export const updateOrderStatus = async (
  outlet: OutletCtx,
  orderId: string,
  to: OrderStatus,
  meta: AuditMeta,
) => {
  const updated = await prisma.$transaction(async (tx) => {
    const order = ensureFound(await repo.findOrderById(tx, outlet.id, orderId));
    if (!canTransition(order.status, to))
      throw invalidTransition(order.status, to);

    // Order tidak boleh selesai sebelum lunas.
    if (
      to === "COMPLETED" &&
      (await repo.countPaidPayments(tx, orderId)) === 0
    ) {
      throw new HttpError(
        409,
        "order_unpaid",
        undefined,
        "Order must be paid before it can be completed",
      );
    }

    await setStatus(tx, orderId, order.status, to);
    if (to === "SERVED" || to === "COMPLETED") await releaseReadyTickets(tx, orderId);
    await writeAudit(tx, {
      ...meta,
      action: "order.update-status",
      entity: "Order",
      entityId: orderId,
      businessId: outlet.businessId,
      outletId: outlet.id,
      oldValues: { status: order.status },
      newValues: { status: to },
    });
    return ensureFound(await repo.findOrderById(tx, outlet.id, orderId));
  });

  // Layar dapur menerima tiket READY dengan order.status baru → dihapus dari layar.
  if (to === "SERVED" || to === "COMPLETED") await publishOrderTickets(outlet.id, orderId);
  return updated;
};

// canManage = MANAGER outlet atau OWNER/ADMIN business.
export const cancelOrder = async (
  outlet: OutletCtx,
  orderId: string,
  reason: string,
  actor: { meta: AuditMeta; canManage: boolean },
) => {
  let closedOnline: { id: string; provider: string | null }[] = [];
  let stockEvents: StockEvents | null = null;
  const cancelled = await prisma.$transaction(async (tx) => {
    await repo.lockOrder(tx, orderId);
    const order = ensureFound(await repo.findOrderById(tx, outlet.id, orderId));
    if (!CANCELLABLE.includes(order.status))
      throw invalidTransition(order.status, "CANCELLED");
    if (CANCEL_NEEDS_MANAGER.includes(order.status) && !actor.canManage) {
      throw new HttpError(
        403,
        "forbidden",
        undefined,
        "Only a manager can cancel an order that is being prepared",
      );
    }
    // Order yang sudah dibayar harus lewat refund (P5), bukan cancel biasa.
    if ((await repo.countPaidPayments(tx, orderId)) > 0) {
      throw new HttpError(
        409,
        "order_paid",
        undefined,
        "Paid orders must be refunded instead of cancelled",
      );
    }

    await setStatus(tx, orderId, order.status, "CANCELLED");
    await cancelTicketsForOrder(tx, orderId);
    stockEvents = await returnOrderStock(tx, outlet, orderId, {
      userId: actor.meta.userId,
      reason,
    });
    closedOnline = await closePendingOnlinePayments(tx, orderId);
    await writeAudit(tx, {
      ...actor.meta,
      action: "order.cancel",
      entity: "Order",
      entityId: orderId,
      businessId: outlet.businessId,
      outletId: outlet.id,
      oldValues: { status: order.status },
      newValues: { status: "CANCELLED" },
      description: reason,
    });
    return ensureFound(await repo.findOrderById(tx, outlet.id, orderId));
  });

  // Setelah commit: layar dapur menghapus tiket yang dibatalkan.
  await publishOrderTickets(outlet.id, orderId);
  if (stockEvents) await publishStockEvents(outlet, stockEvents);
  await cancelAtGateway(closedOnline);
  return cancelled;
};

// Order QR yang menahan stok tapi ditinggal tanpa dibayar: dibatalkan otomatis supaya
// barangnya bisa dijual lagi. Dipanggil job berkala (jobs/scheduler.ts).
const ABANDONED_BATCH = 200;

export const cancelAbandonedOrders = async (now = new Date()) => {
  const minutes = env.UNPAID_ORDER_EXPIRY_MINUTES;
  if (minutes <= 0) return { cancelled: 0 };
  const idleSince = new Date(now.getTime() - minutes * 60_000);

  let cancelled = 0;
  for (const { id: orderId, total, outlet } of await repo.findAbandonedOrders(
    idleSince,
    now,
    ABANDONED_BATCH,
  )) {
    try {
      // Webhook bisa terlambat / hilang: tanya gateway dulu, jangan batalkan yang sudah dibayar.
      await syncPendingOnlinePayments(orderId);
      const stockEvents = await prisma.$transaction(async (tx) => {
        await repo.lockOrder(tx, orderId);
        // Dibaca ulang setelah lock: bisa saja baru dibayar, ditambah item, atau membuka
        // checkout. Checkout yang statusnya belum pasti juga ditunda ke putaran berikutnya.
        if (!(await repo.isStillAbandoned(tx, orderId, idleSince))) return null;
        await setStatus(tx, orderId, "PENDING_PAYMENT", "CANCELLED");
        const reason = `Tidak dibayar dalam ${minutes} menit`;
        const changes = await returnOrderStock(tx, outlet, orderId, { reason });
        await writeAudit(tx, {
          actorType: "SYSTEM",
          action: "order.auto-cancel",
          entity: "Order",
          entityId: orderId,
          businessId: outlet.businessId,
          outletId: outlet.id,
          oldValues: { status: "PENDING_PAYMENT" },
          newValues: { status: "CANCELLED" },
          description: reason,
        });
        return changes;
      });
      if (!stockEvents) continue;
      cancelled++;
      await publishStockEvents(outlet, stockEvents);
      emitToCashier(outlet.id, "cashier:order-updated", { orderId, total, needsAttention: false });
    } catch (err) {
      logger.error({ err, orderId }, "order: gagal membatalkan order yang ditinggal");
    }
  }
  return { cancelled };
};

// ---------------------------------------------------------------------------
// Hapus item dari order yang BELUM dibayar (mis. dapur menandai tidak tersedia).
// Total order dihitung ulang dari item yang tersisa (pajak/service/diskon snapshot order),
// jadi pelanggan hanya membayar yang bisa dibuat. Tidak ada uang yang dikembalikan.
// Checkout online yang masih terbuka ditutup, karena nominalnya sudah tidak sama.
// Untuk menghapus semua item, batalkan order (cancel).
// ---------------------------------------------------------------------------

// Order hanya bisa diubah (hapus/tambah item, diskon) selama belum lunas dan belum selesai/batal.
const assertEditable = (
  order: { status: OrderStatus; _count: { payments: number } },
  paidHint: string,
) => {
  if (order.status === "CANCELLED" || order.status === "COMPLETED") {
    throw new HttpError(
      409,
      "order_not_editable",
      { status: [order.status] },
      `Order with status ${order.status} cannot be changed`,
    );
  }
  if (order._count.payments > 0) {
    throw new HttpError(
      409,
      "order_already_paid",
      undefined,
      `Order is already paid; ${paidHint}`,
    );
  }
};

export const voidUnpaidItems = async (
  outlet: OutletCtx,
  orderId: string,
  input: VoidItemsInput,
  meta: AuditMeta,
) => {
  let closedOnline: { id: string; provider: string | null }[] = [];
  let stockEvents: StockEvents | null = null;
  const order = await prisma.$transaction(async (tx) => {
    await repo.lockOrder(tx, orderId);
    const order = ensureFound(await repo.findOrderForVoid(tx, outlet.id, orderId));
    assertEditable(order, "use a cash refund instead");

    const byId = new Map(order.items.map((i) => [i.id, i]));
    for (const id of input.itemIds) {
      const item = byId.get(id);
      if (!item) {
        throw new HttpError(404, "order_item_not_found", { itemIds: [id] }, "Order item not found");
      }
      if (item.voidedAt) {
        throw new HttpError(409, "item_already_voided", { itemIds: [id] }, "Item is already removed");
      }
    }
    const targets = new Set(input.itemIds);
    const remaining = order.items.filter((i) => !i.voidedAt && !targets.has(i.id));
    if (remaining.length === 0) {
      throw new HttpError(
        409,
        "order_would_be_empty",
        undefined,
        "Cancel the order to remove all items",
      );
    }

    const priced = repriceOrder(order, remaining);
    await repo.voidOrderItems(tx, input.itemIds, new Date());
    await repo.updateOrderTotals(tx, orderId, {
      subtotal: priced.subtotal,
      discountAmount: priced.discountAmount,
      taxAmount: priced.taxAmount,
      serviceChargeAmount: priced.serviceChargeAmount,
      total: priced.total,
    });
    await cancelTicketItemsForOrderItems(tx, orderId, input.itemIds);
    stockEvents = await returnOrderStock(tx, outlet, orderId, {
      itemIds: input.itemIds,
      userId: meta.userId,
      reason: input.reason,
    });
    closedOnline = await closePendingOnlinePayments(tx, orderId);

    await writeAudit(tx, {
      ...meta,
      action: "order.void-items",
      entity: "Order",
      entityId: orderId,
      businessId: outlet.businessId,
      outletId: outlet.id,
      oldValues: { subtotal: order.subtotal, total: order.total },
      newValues: { subtotal: priced.subtotal, total: priced.total, itemIds: input.itemIds },
      description: input.reason,
    });
    return ensureFound(await repo.findOrderById(tx, outlet.id, orderId));
  });

  // Setelah commit: dapur menghapus item batal, layar kasir lain memperbarui order.
  if (stockEvents) await publishStockEvents(outlet, stockEvents);
  await publishOrderTickets(outlet.id, orderId);
  await cancelAtGateway(closedOnline);
  emitToCashier(outlet.id, "cashier:order-updated", {
    orderId,
    total: order.total,
    needsAttention: order.items.some((i) => i.unavailableAt && !i.voidedAt),
  });
  return order;
};

// ---------------------------------------------------------------------------
// Tambah item ke order yang sudah berjalan (open bill), selama belum dibayar.
// Harga item baru = harga katalog saat ini; pajak/service memakai snapshot order.
// Order yang sudah di dapur mendapat tiket BARU berisi item tambahan saja.
// Setelah lunas, tambahan dibuat sebagai order baru.
// ---------------------------------------------------------------------------

type OrderDetail = NonNullable<Awaited<ReturnType<typeof repo.findOrderById>>>;

export const addOrderItems = async (
  outlet: OutletCtx,
  orderId: string,
  input: AddItemsInput,
  meta: AuditMeta,
  idem: Idempotency | null = null,
): Promise<OrderDetail> => {
  const stored = await findStoredResponse<OrderDetail>(idem);
  if (stored) return stored;

  let closedOnline: { id: string; provider: string | null }[] = [];
  const result = await prisma.$transaction(async (tx) => {
    const replay = await claimIdempotencyKey<OrderDetail>(tx, idem);
    if (replay) return { replay };
    await repo.lockOrder(tx, orderId);
    const order = ensureFound(await repo.findOrderForVoid(tx, outlet.id, orderId));
    assertEditable(order, "create a new order for additional items");

    const productIds = [...new Set(input.items.map((i) => i.productId))];
    const products = await repo.findSellableProducts(tx, outlet.businessId, outlet.id, productIds);
    const drafts = buildLines(products, input.items, outlet.timezone);
    const stock = await reserveStock(tx, outlet, drafts);
    const created = [];
    for (const [i, d] of drafts.entries()) {
      created.push(
        await repo.createOrderItem(tx, {
          orderId,
          ...itemCreateData(d, priceLine(d.pricing), stock.held[i]!),
        }),
      );
    }
    await recordSale(tx, outlet.id, stock, { orderId, userId: meta.userId });

    const live = [...order.items.filter((i) => !i.voidedAt), ...created];
    const priced = repriceOrder(order, live);
    await repo.updateOrderTotals(tx, orderId, {
      subtotal: priced.subtotal,
      discountAmount: priced.discountAmount,
      taxAmount: priced.taxAmount,
      serviceChargeAmount: priced.serviceChargeAmount,
      total: priced.total,
    });

    // Order QR yang belum dibayar belum masuk dapur; tiketnya dibuat saat lunas (semua item).
    if (order.status !== "PENDING_PAYMENT") {
      await createTicketForItems(tx, outlet.id, orderId, created.map((c) => c.id));
      await repo.reopenOrderForKitchen(tx, orderId);
    }
    // Nominal berubah → checkout online yang masih terbuka tidak berlaku lagi.
    closedOnline = await closePendingOnlinePayments(tx, orderId);

    await writeAudit(tx, {
      ...meta,
      action: "order.add-items",
      entity: "Order",
      entityId: orderId,
      businessId: outlet.businessId,
      outletId: outlet.id,
      oldValues: { subtotal: order.subtotal, total: order.total },
      newValues: {
        subtotal: priced.subtotal,
        total: priced.total,
        itemIds: created.map((c) => c.id),
      },
    });
    const detail = ensureFound(await repo.findOrderById(tx, outlet.id, orderId));
    await saveIdempotentResponse(tx, idem, detail);
    return { detail, stockEvents: stock.events };
  });
  if ("replay" in result) return result.replay!;

  const order = result.detail;
  await publishStockEvents(outlet, result.stockEvents);
  await publishOrderTickets(outlet.id, orderId);
  await cancelAtGateway(closedOnline);
  emitToCashier(outlet.id, "cashier:order-updated", {
    orderId,
    total: order.total,
    needsAttention: order.items.some((i) => i.unavailableAt && !i.voidedAt),
  });
  return order;
};

// ---------------------------------------------------------------------------
// Diskon manual (MANAGER) untuk order yang belum dibayar.
// PERCENT dihitung dari subtotal item yang berlaku dan ikut berubah bila item berubah;
// AMOUNT tetap (tidak boleh melebihi subtotal). Pajak & service dihitung dari
// subtotal - diskon. input = null → hapus diskon.
// ---------------------------------------------------------------------------

export const setOrderDiscount = async (
  outlet: OutletCtx,
  orderId: string,
  input: DiscountInput | null,
  actor: { userId: string; meta: AuditMeta },
) => {
  let closedOnline: { id: string; provider: string | null }[] = [];
  const order = await prisma.$transaction(async (tx) => {
    await repo.lockOrder(tx, orderId);
    const order = ensureFound(await repo.findOrderForVoid(tx, outlet.id, orderId));
    assertEditable(order, "discounts can only be given before payment");

    const live = order.items.filter((i) => !i.voidedAt);
    const spec = input
      ? {
          discountType: input.type,
          discountRate: input.type === "PERCENT" ? money(input.value) : null,
          discountAmount: input.type === "AMOUNT" ? money(input.value) : money(0),
        }
      : { discountType: null, discountRate: null, discountAmount: money(0) };

    const priced = repriceOrder({ ...order, ...spec }, live);
    if (input?.type === "AMOUNT" && money(input.value).greaterThan(priced.subtotal)) {
      throw new HttpError(
        400,
        "discount_exceeds_subtotal",
        { value: [`maximum_${priced.subtotal.toString()}`] },
        "Discount is larger than the order subtotal",
      );
    }

    await repo.updateOrderDiscount(tx, orderId, {
      discountType: spec.discountType,
      discountRate: spec.discountRate,
      discountReason: input?.reason ?? null,
      discountedById: input ? actor.userId : null,
      subtotal: priced.subtotal,
      discountAmount: priced.discountAmount,
      taxAmount: priced.taxAmount,
      serviceChargeAmount: priced.serviceChargeAmount,
      total: priced.total,
    });
    closedOnline = await closePendingOnlinePayments(tx, orderId);

    await writeAudit(tx, {
      ...actor.meta,
      action: input ? "order.discount" : "order.discount-remove",
      entity: "Order",
      entityId: orderId,
      businessId: outlet.businessId,
      outletId: outlet.id,
      oldValues: {
        discountType: order.discountType,
        discountRate: order.discountRate,
        discountAmount: order.discountAmount,
        total: order.total,
      },
      newValues: {
        discountType: spec.discountType,
        discountRate: spec.discountRate,
        discountAmount: priced.discountAmount,
        total: priced.total,
      },
      description: input?.reason,
    });
    return ensureFound(await repo.findOrderById(tx, outlet.id, orderId));
  });

  await cancelAtGateway(closedOnline);
  emitToCashier(outlet.id, "cashier:order-updated", {
    orderId,
    total: order.total,
    needsAttention: order.items.some((i) => i.unavailableAt && !i.voidedAt),
  });
  return order;
};
