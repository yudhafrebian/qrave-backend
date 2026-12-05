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
import type { Money } from "../../lib/money";
import { paginated } from "../../lib/pagination";
import { isSoldOutToday } from "../../lib/sold-out";
import { ensureFound } from "../../lib/tenant-guard";
import { getActiveChargeSetting } from "../outlet/outlet.service";
import { resolvePublicTable } from "../table/table.service";
import { priceOrder, type PricingLine } from "./order.pricing";
import type {
  CreatePosOrderInput,
  CreateQrOrderInput,
  ListOrdersQuery,
  OrderItemInput,
} from "./order.schema";
import {
  CANCEL_NEEDS_MANAGER,
  CANCELLABLE,
  canTransition,
} from "./order.status";
import {
  cancelTicketsForOrder,
  createTicketForOrder,
  publishOrderTickets,
} from "../kitchen/kitchen.service";
import * as repo from "./order.repository";
import {
  cancelAtGateway,
  closePendingOnlinePayments,
} from "../payment/payment.service";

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
      if (isSoldOutToday(found.outletPrices[0]!.soldOutDate, timezone)) {
        fail(`items.${i}.variantId`, "sold_out");
        return null;
      }
      variant = found;
      basePrice = found.outletPrices[0]!.price;
    } else {
      if (item.variantId) {
        fail(`items.${i}.variantId`, "not_allowed");
        return null;
      }
      basePrice = product.outletPrices[0]!.price;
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

const createOrder = async (input: CreateOrderInput, meta: AuditMeta) => {
  const order = await prisma.$transaction(async (tx) => {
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
        create: drafts.map((d, i) => ({
          productId: d.productId,
          variantId: d.variantId,
          productName: d.productName,
          variantName: d.variantName,
          quantity: d.quantity,
          unitPrice: priced.lines[i]!.unitPrice,
          subtotal: priced.lines[i]!.subtotal,
          notes: d.notes,
          modifiers: {
            create: d.modifiers.map((m) => ({
              modifierOptionId: m.id,
              name: m.name,
              priceAdjustment: m.priceAdjustment,
              quantity: 1,
            })),
          },
        })),
      },
    });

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
    return order;
  });

  // Setelah commit: kirim tiket baru ke layar dapur.
  if (order.status === "PLACED")
    await publishOrderTickets(input.outlet.id, order.id);
  return order;
};

// Kasir / POS: langsung PLACED (bayar belakangan).
export const createPosOrder = async (
  outlet: OutletCtx,
  userId: string,
  input: CreatePosOrderInput,
  meta: AuditMeta,
) => {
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
  );
};

// Pelanggan via QR meja: PENDING_PAYMENT, baru masuk dapur setelah bayar (P5).
export const createQrOrder = async (
  qrToken: string,
  input: CreateQrOrderInput,
  meta: AuditMeta,
) => {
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

export const updateOrderStatus = (
  outlet: OutletCtx,
  orderId: string,
  to: OrderStatus,
  meta: AuditMeta,
) =>
  prisma.$transaction(async (tx) => {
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

// canManage = MANAGER outlet atau OWNER/ADMIN business.
export const cancelOrder = async (
  outlet: OutletCtx,
  orderId: string,
  reason: string,
  actor: { meta: AuditMeta; canManage: boolean },
) => {
  let closedOnline: { id: string; provider: string | null }[] = [];
  const cancelled = await prisma.$transaction(async (tx) => {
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
  await cancelAtGateway(closedOnline);
  return cancelled;
};
