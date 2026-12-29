import { prisma } from "../../config/prisma";
import type { ChargeMode, OrderType, PaymentMethod } from "../../generated/prisma/enums";
import { writeAudit, type AuditMeta } from "../../lib/audit";
import { HttpError } from "../../lib/errors";
import { money, type Money } from "../../lib/money";
import { ensureFound } from "../../lib/tenant-guard";
import { priceOrder } from "../order/order.pricing";
import { getActiveChargeSetting } from "../outlet/outlet.service";
import * as repo from "./receipt.repository";
import type { ReceiptSettingInput } from "./receipt.schema";
import {
  charsPerLine,
  formatDateTime,
  formatRate,
  formatRupiah,
  TextBuilder,
} from "./receipt.text";

// Backend hanya menyusun DATA struk (terstruktur + teks lebar tetap). Pencetakan terjadi
// di perangkat kasir: cetak browser (CSS 58/80 mm, atau tampilkan `text` di <pre>),
// atau kirim `text` ke printer thermal Bluetooth/LAN (ESC/POS).

export type OutletRef = { id: string; businessId: string };

const PAYMENT_LABEL: Record<PaymentMethod, string> = {
  CASH: "Tunai",
  QRIS: "QRIS",
  VIRTUAL_ACCOUNT: "Virtual Account",
  E_WALLET: "E-Wallet",
  DEBIT_CARD: "Kartu Debit",
  CREDIT_CARD: "Kartu Kredit",
  BANK_TRANSFER: "Transfer Bank",
  OTHER: "Lainnya",
};

const ORDER_TYPE_LABEL: Record<OrderType, string> = {
  DINE_IN: "Makan di tempat",
  TAKEAWAY: "Bawa pulang",
};

// ---------------------------------------------------------------------------
// Pengaturan struk
// ---------------------------------------------------------------------------

const DEFAULT_SETTING = { header: null, footer: null, paperWidth: 58, taxId: null };

const toSetting = (row: {
  header: string | null;
  footer: string | null;
  paperWidth: number;
  taxId: string | null;
}) => ({
  header: row.header,
  footer: row.footer,
  paperWidth: row.paperWidth,
  taxId: row.taxId,
  charsPerLine: charsPerLine(row.paperWidth),
});

export const getReceiptSetting = async (outletId: string) =>
  toSetting((await repo.findReceiptSetting(prisma, outletId)) ?? DEFAULT_SETTING);

export const replaceReceiptSetting = (
  outlet: OutletRef,
  input: ReceiptSettingInput,
  meta: AuditMeta,
) =>
  prisma.$transaction(async (tx) => {
    const before = await repo.findReceiptSetting(tx, outlet.id);
    const after = await repo.upsertReceiptSetting(tx, outlet.id, input);
    await writeAudit(tx, {
      ...meta,
      action: "outlet.receipt-setting",
      entity: "OutletReceiptSetting",
      entityId: outlet.id,
      businessId: outlet.businessId,
      outletId: outlet.id,
      oldValues: before ? toSetting(before) : null,
      newValues: toSetting(after),
    });
    return toSetting(after);
  });

// ---------------------------------------------------------------------------
// Struk pelanggan
// ---------------------------------------------------------------------------

const itemName = (i: { productName: string; variantName: string | null }) =>
  i.variantName ? `${i.productName} (${i.variantName})` : i.productName;

const charge = (
  mode: ChargeMode,
  name: string | null,
  fallback: string,
  rate: Money,
  amount: Money,
) =>
  mode === "NONE" || amount.isZero()
    ? null
    : { mode, name: name ?? fallback, rate, amount };

type Setting = Awaited<ReturnType<typeof getReceiptSetting>>;

const notPrintable = (status: string, message: string) =>
  new HttpError(409, "order_not_printable", { status: [status] }, message);

const buildReceipt = (
  order: repo.OrderForPrint,
  setting: Setting,
  printNumber: number | null,
  printedAt: Date,
) => {
  const payment = order.payments[0] ?? null;
  const type = payment ? ("RECEIPT" as const) : ("BILL" as const);
  const tz = order.outlet.timezone;

  // Item yang dihapus sebelum bayar (void-items) tidak pernah ditagih → tidak dicetak.
  // Item yang direfund tunai tetap tampil (sudah dibayar), plus bagian refund di bawah.
  const items = order.items
    .filter((i) => !i.voidedAt || i.cashRefundId)
    .map((i) => ({
      id: i.id,
      name: itemName(i),
      quantity: i.quantity,
      unitPrice: i.unitPrice,
      subtotal: i.subtotal,
      modifiers: i.modifiers.map((m) => m.name),
      notes: i.notes,
    }));
  const refundedItems = order.items
    .filter((i) => i.cashRefundId)
    .map((i) => ({ id: i.id, name: itemName(i), quantity: i.quantity }));

  const serviceCharge = charge(
    order.serviceChargeMode,
    order.serviceChargeName,
    "Service",
    order.serviceChargeRate,
    order.serviceChargeAmount,
  );
  const tax = charge(order.taxMode, order.taxName, "Pajak", order.taxRate, order.taxAmount);
  const totals = {
    subtotal: order.subtotal,
    discountAmount: order.discountAmount,
    discount: money(order.discountAmount).isZero()
      ? null
      : { type: order.discountType, rate: order.discountRate, reason: order.discountReason },
    serviceCharge,
    tax,
    total: order.total,
    refundedAmount: order.refundedAmount,
    netTotal: money(order.total).minus(order.refundedAmount),
  };
  const cashierName = payment?.recordedBy?.name ?? order.createdBy?.name ?? null;
  const isCopy = printNumber !== null && printNumber > 1;

  // ---- teks
  const t = new TextBuilder(setting.charsPerLine);
  t.center(order.outlet.business.name);
  if (order.outlet.name !== order.outlet.business.name) t.center(order.outlet.name);
  if (order.outlet.address) t.center(order.outlet.address);
  if (order.outlet.phone) t.center(`Telp ${order.outlet.phone}`);
  if (setting.taxId) t.center(`NPWP ${setting.taxId}`);
  if (setting.header) t.center(setting.header);
  t.divider();
  if (type === "BILL") t.center("TAGIHAN - BELUM DIBAYAR");
  if (isCopy) t.center(`SALINAN (cetakan ke-${printNumber})`);
  t.field("No", order.orderNumber);
  t.field("Waktu", formatDateTime(payment?.paidAt ?? order.createdAt, tz));
  if (cashierName) t.field("Kasir", cashierName);
  t.field("Tipe", ORDER_TYPE_LABEL[order.orderType]);
  if (order.table) t.field("Meja", order.table.name);
  if (order.customerName) t.field("Nama", order.customerName);
  t.divider();
  for (const i of items) {
    t.text(i.name);
    t.row(`${i.quantity} x ${formatRupiah(i.unitPrice)}`, formatRupiah(i.subtotal), 2);
    for (const m of i.modifiers) t.text(`+ ${m}`, 2);
    if (i.notes) t.text(`* ${i.notes}`, 2);
  }
  t.divider();
  t.row("Subtotal", formatRupiah(totals.subtotal));
  if (totals.discount) {
    const label =
      totals.discount.type === "PERCENT" && totals.discount.rate
        ? `Diskon ${formatRate(totals.discount.rate)}%`
        : "Diskon";
    t.row(label, formatRupiah(money(totals.discountAmount).negated()));
  }
  for (const c of [serviceCharge, tax]) {
    if (c?.mode === "ADDED") t.row(`${c.name} ${formatRate(c.rate)}%`, formatRupiah(c.amount));
  }
  t.row("TOTAL", formatRupiah(totals.total));
  for (const c of [serviceCharge, tax]) {
    if (c?.mode === "INCLUDED")
      t.row(`Termasuk ${c.name} ${formatRate(c.rate)}%`, formatRupiah(c.amount));
  }
  if (payment) {
    t.divider();
    if (payment.method === "CASH" && payment.cashReceived) {
      t.row("Tunai", formatRupiah(payment.cashReceived));
      t.row("Kembali", formatRupiah(payment.changeAmount ?? 0));
    } else {
      t.row(PAYMENT_LABEL[payment.method], formatRupiah(payment.amount));
    }
  }
  if (refundedItems.length > 0) {
    t.divider();
    t.text("REFUND TUNAI");
    for (const i of refundedItems) t.text(`${i.quantity} x ${i.name}`, 2);
    t.row("Refund", formatRupiah(money(totals.refundedAmount).negated()));
    t.row("TOTAL BERSIH", formatRupiah(totals.netTotal));
  }
  t.divider();
  if (setting.footer) t.center(setting.footer);
  t.center(`Dicetak ${formatDateTime(printedAt, tz)}`);

  return {
    type,
    printNumber,
    isCopy,
    paperWidth: setting.paperWidth,
    charsPerLine: setting.charsPerLine,
    printedAt,
    outlet: {
      businessName: order.outlet.business.name,
      name: order.outlet.name,
      address: order.outlet.address,
      phone: order.outlet.phone,
      taxId: setting.taxId,
      timezone: tz,
    },
    header: setting.header,
    footer: setting.footer,
    order: {
      id: order.id,
      orderNumber: order.orderNumber,
      orderType: order.orderType,
      source: order.source,
      status: order.status,
      tableName: order.table?.name ?? null,
      customerName: order.customerName,
      createdAt: order.createdAt,
    },
    cashierName,
    items,
    totals,
    payment: payment
      ? {
          method: payment.method,
          methodLabel: PAYMENT_LABEL[payment.method],
          amount: payment.amount,
          cashReceived: payment.cashReceived,
          changeAmount: payment.changeAmount,
          paidAt: payment.paidAt,
        }
      : null,
    refundedItems,
    text: t.toString(),
  };
};

// Order lunas → STRUK (dihitung; cetakan ke-2 dst. = SALINAN + audit).
// Belum dibayar → TAGIHAN (pre-bill, tidak dihitung). Batal tanpa pembayaran → 409.
export const printReceipt = async (outlet: OutletRef, orderId: string, meta: AuditMeta) => {
  const order = ensureFound(await repo.findOrderForPrint(prisma, outlet.id, orderId));
  const paid = order.payments.length > 0;
  if (!paid && order.status === "CANCELLED") {
    throw notPrintable(order.status, "Cancelled order has no receipt");
  }
  const setting = await getReceiptSetting(outlet.id);

  let printNumber: number | null = null;
  if (paid) {
    printNumber = await prisma.$transaction(async (tx) => {
      const { receiptPrintCount } = await repo.incrementReceiptPrintCount(tx, orderId);
      if (receiptPrintCount > 1) {
        await writeAudit(tx, {
          ...meta,
          action: "order.receipt-reprint",
          entity: "Order",
          entityId: orderId,
          businessId: outlet.businessId,
          outletId: outlet.id,
          newValues: { orderNumber: order.orderNumber, printNumber: receiptPrintCount },
        });
      }
      return receiptPrintCount;
    });
  }
  return buildReceipt(order, setting, printNumber, new Date());
};

// ---------------------------------------------------------------------------
// Pratinjau halaman pengaturan struk: isi form yang BELUM disimpan + order contoh.
// Identitas outlet, pajak, dan service charge memakai data outlet yang sebenarnya.
// Tidak menyimpan apa pun. Disusun buildReceipt, jadi sama persis dengan hasil cetak.
// ---------------------------------------------------------------------------

const SAMPLE_ITEMS = [
  { name: "Kopi Susu", quantity: 2, price: 20000, modifier: { name: "Extra shot", price: 5000 } },
  { name: "Teh", quantity: 1, price: 10000, modifier: null },
];

export const previewReceipt = async (outletId: string, input: ReceiptSettingInput) => {
  const [outlet, chargeSetting] = await Promise.all([
    repo.findOutletForPrint(prisma, outletId),
    getActiveChargeSetting(prisma, outletId),
  ]);
  const taxMode = chargeSetting?.taxMode ?? "NONE";
  const taxRate = money(chargeSetting?.taxRate ?? 0);
  const serviceChargeMode = chargeSetting?.serviceChargeMode ?? "NONE";
  const serviceChargeRate = money(chargeSetting?.serviceChargeRate ?? 0);
  const priced = priceOrder({
    lines: SAMPLE_ITEMS.map((i) => ({
      basePrice: money(i.price),
      quantity: i.quantity,
      modifierPrices: i.modifier ? [money(i.modifier.price)] : [],
    })),
    tax: { mode: taxMode, rate: taxRate },
    serviceCharge: { mode: serviceChargeMode, rate: serviceChargeRate },
  });

  const now = new Date();
  const cashReceived = priced.total.greaterThan(100000) ? priced.total : money(100000);
  const sample: repo.OrderForPrint = {
    id: "contoh",
    orderNumber: "CONTOH-0001",
    orderType: "DINE_IN",
    source: "POS",
    status: "COMPLETED",
    customerName: "Pelanggan",
    notes: null,
    createdAt: now,
    subtotal: priced.subtotal,
    discountAmount: priced.discountAmount,
    discountType: null,
    discountRate: null,
    discountReason: null,
    taxMode,
    taxName: chargeSetting?.taxName ?? null,
    taxRate,
    taxAmount: priced.taxAmount,
    serviceChargeMode,
    serviceChargeName: chargeSetting?.serviceChargeName ?? null,
    serviceChargeRate,
    serviceChargeAmount: priced.serviceChargeAmount,
    total: priced.total,
    refundedAmount: money(0),
    receiptPrintCount: 0,
    table: { name: "Meja 1" },
    createdBy: { name: "Kasir" },
    outlet,
    items: SAMPLE_ITEMS.map((i, n) => ({
      id: `contoh-${n + 1}`,
      productName: i.name,
      variantName: null,
      quantity: i.quantity,
      unitPrice: priced.lines[n]!.unitPrice,
      subtotal: priced.lines[n]!.subtotal,
      notes: null,
      unavailableAt: null,
      voidedAt: null,
      cashRefundId: null,
      modifiers: i.modifier ? [{ name: i.modifier.name }] : [],
    })),
    payments: [
      {
        method: "CASH",
        amount: priced.total,
        cashReceived,
        changeAmount: cashReceived.minus(priced.total),
        paidAt: now,
        recordedBy: { name: "Kasir" },
      },
    ],
  };
  const { paperWidth, charsPerLine, text } = buildReceipt(sample, toSetting(input), 1, now);
  return { paperWidth, charsPerLine, text };
};

// ---------------------------------------------------------------------------
// Slip dapur: item tanpa harga, dicetak di kasir (cadangan bila layar dapur mati /
// internet putus, atau outlet tanpa layar dapur).
// ---------------------------------------------------------------------------

export const getKitchenSlip = async (outletId: string, orderId: string) => {
  const order = ensureFound(await repo.findOrderForPrint(prisma, outletId, orderId));
  if (order.status === "CANCELLED" || order.status === "PENDING_PAYMENT") {
    throw notPrintable(
      order.status,
      order.status === "CANCELLED"
        ? "Cancelled order has no kitchen slip"
        : "Order is not paid yet, so it should not be prepared",
    );
  }
  const setting = await getReceiptSetting(outletId);
  const tz = order.outlet.timezone;
  const printedAt = new Date();

  // Hanya item yang masih harus dibuat.
  const items = order.items
    .filter((i) => !i.voidedAt && !i.unavailableAt)
    .map((i) => ({
      id: i.id,
      name: itemName(i),
      quantity: i.quantity,
      modifiers: i.modifiers.map((m) => m.name),
      notes: i.notes,
    }));

  const t = new TextBuilder(setting.charsPerLine);
  t.center("SLIP DAPUR");
  t.center(order.orderNumber);
  t.divider();
  t.field("Waktu", formatDateTime(order.createdAt, tz));
  t.field("Tipe", ORDER_TYPE_LABEL[order.orderType]);
  if (order.table) t.field("Meja", order.table.name);
  if (order.customerName) t.field("Nama", order.customerName);
  t.divider();
  for (const i of items) {
    t.text(`${i.quantity}x ${i.name}`);
    for (const m of i.modifiers) t.text(`+ ${m}`, 3);
    if (i.notes) t.text(`* ${i.notes}`, 3);
  }
  if (order.notes) {
    t.divider();
    t.text(`Catatan: ${order.notes}`);
  }
  t.divider();
  t.center(`Dicetak ${formatDateTime(printedAt, tz)}`);

  return {
    paperWidth: setting.paperWidth,
    charsPerLine: setting.charsPerLine,
    printedAt,
    order: {
      id: order.id,
      orderNumber: order.orderNumber,
      orderType: order.orderType,
      status: order.status,
      tableName: order.table?.name ?? null,
      customerName: order.customerName,
      notes: order.notes,
      createdAt: order.createdAt,
    },
    items,
    text: t.toString(),
  };
};
