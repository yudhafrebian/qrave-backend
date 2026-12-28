import { businessDate } from "../../lib/counter";
import { HttpError } from "../../lib/errors";
import { money, roundIDR, type MoneyInput } from "../../lib/money";
import * as repo from "./report.repository";
import type { ReportRangeQuery, TopProductsQuery } from "./report.schema";

type OutletCtx = { id: string; timezone: string };

const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_RANGE_DAYS = 366;

// Nominal di response = string rupiah, sama seperti endpoint lain ("20000").
const rp = (value: MoneyInput) => money(value).toString();

const rangeError = (field: "from" | "to", message: string) =>
  new HttpError(400, "validation_failed", { [field]: [message] }, "Invalid Data");

// Default: hari ini menurut `timezone`. Hanya `from` → sampai hari ini; hanya `to` → satu hari.
const resolveDates = (timezone: string, query: ReportRangeQuery) => {
  const today = businessDate(timezone);
  const to = query.to ?? today;
  const from = query.from ?? to;
  if (from > to) throw rangeError("from", "Tanggal awal harus sebelum tanggal akhir");
  const days = (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;
  if (days > MAX_RANGE_DAYS) {
    throw rangeError("to", `Rentang laporan maksimal ${MAX_RANGE_DAYS} hari`);
  }
  return { from, to };
};

export const resolveRange = (
  outlet: OutletCtx,
  query: ReportRangeQuery,
): repo.ReportRange => ({
  outletId: outlet.id,
  timezone: outlet.timezone,
  ...resolveDates(outlet.timezone, query),
});

const rangeInfo = (r: repo.ReportRange) => ({
  from: r.from,
  to: r.to,
  timezone: r.timezone,
});

// ---------------------------------------------------------------------------
// Ringkasan penjualan + per metode bayar
// ---------------------------------------------------------------------------

export const getSummary = async (outlet: OutletCtx, query: ReportRangeQuery) => {
  const r = resolveRange(outlet, query);
  const [sales, refunds, cashRefunds, cancelledOrders, methods] = await Promise.all([
    repo.salesTotals(r),
    repo.refundTotals(r),
    repo.cashRefundTotals(r),
    repo.countCancelledOrders(r),
    repo.salesByPaymentMethod(r),
  ]);

  const total = money(sales.total);
  return {
    range: rangeInfo(r),
    sales: {
      orderCount: sales.orderCount,
      subtotal: rp(sales.subtotal),
      discount: rp(sales.discount),
      tax: rp(sales.tax),
      serviceCharge: rp(sales.serviceCharge),
      total: rp(total),
      averageOrder: rp(
        sales.orderCount ? roundIDR(total.dividedBy(sales.orderCount)) : 0,
      ),
      // Setelah dikurangi refund tunai di kasir (uang keluar dari laci).
      netTotal: rp(total.minus(cashRefunds.amount)),
    },
    // Refund seluruh pembayaran (kasir / dashboard gateway): tidak dihitung di sales.
    refunds: { count: refunds.count, amount: rp(refunds.amount) },
    // Refund tunai sebagian/seluruh item setelah lunas (mis. menu habis).
    cashRefunds: { count: cashRefunds.count, amount: rp(cashRefunds.amount) },
    cancelledOrders,
    paymentMethods: methods.map((m) => ({
      method: m.method,
      channel: m.online ? ("ONLINE" as const) : ("CASHIER" as const),
      orderCount: m.orderCount,
      amount: rp(m.amount),
    })),
  };
};

// ---------------------------------------------------------------------------
// Penjualan per hari (untuk grafik): setiap tanggal di rentang muncul, termasuk yang 0.
// ---------------------------------------------------------------------------

const eachDate = (from: string, to: string) => {
  const dates: string[] = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += DAY_MS) {
    dates.push(new Date(t).toISOString().slice(0, 10));
  }
  return dates;
};

export const getDailySales = async (outlet: OutletCtx, query: ReportRangeQuery) => {
  const r = resolveRange(outlet, query);
  const rows = new Map((await repo.salesByDay(r)).map((d) => [d.date, d]));
  return {
    range: rangeInfo(r),
    days: eachDate(r.from, r.to).map((date) => {
      const row = rows.get(date);
      return {
        date,
        orderCount: row?.orderCount ?? 0,
        sales: rp(row?.sales ?? 0),
      };
    }),
  };
};

// ---------------------------------------------------------------------------
// Produk terlaris
// ---------------------------------------------------------------------------

export const getTopProducts = async (outlet: OutletCtx, query: TopProductsQuery) => {
  const r = resolveRange(outlet, query);
  const rows = await repo.topProducts(r, query.limit);
  return {
    range: rangeInfo(r),
    products: rows.map((p) => ({
      productId: p.productId,
      name: p.name,
      quantity: p.quantity,
      sales: rp(p.sales),
    })),
  };
};

// ===========================================================================
// Laporan lanjutan (fitur advancedReports)
// ===========================================================================

// ---------------------------------------------------------------------------
// Jam ramai: 24 baris (jam 0-23 waktu outlet), termasuk yang 0.
// ---------------------------------------------------------------------------

export const getHourlySales = async (outlet: OutletCtx, query: ReportRangeQuery) => {
  const r = resolveRange(outlet, query);
  const rows = new Map((await repo.salesByHour(r)).map((h) => [h.hour, h]));
  return {
    range: rangeInfo(r),
    hours: Array.from({ length: 24 }, (_, hour) => {
      const row = rows.get(hour);
      return { hour, orderCount: row?.orderCount ?? 0, sales: rp(row?.sales ?? 0) };
    }),
  };
};

// ---------------------------------------------------------------------------
// Per kategori (kategori produk saat ini)
// ---------------------------------------------------------------------------

export const UNCATEGORIZED = "Tanpa kategori";

export const getCategorySales = async (outlet: OutletCtx, query: ReportRangeQuery) => {
  const r = resolveRange(outlet, query);
  const rows = await repo.salesByCategory(r);
  return {
    range: rangeInfo(r),
    categories: rows.map((c) => ({
      categoryId: c.categoryId,
      name: c.name ?? UNCATEGORIZED,
      quantity: c.quantity,
      sales: rp(c.sales),
    })),
  };
};

// ---------------------------------------------------------------------------
// Ekspor CSV pembayaran lunas (termasuk yang kemudian di-refund)
// ---------------------------------------------------------------------------

// Sel CSV: dikutip bila mengandung koma/kutip/baris baru. Teks yang diawali
// = + - @ diberi ' agar tidak dijalankan sebagai rumus oleh Excel (CSV injection).
export const csvCell = (value: string | number) => {
  let s = String(value);
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const CSV_HEADER = [
  "Waktu Lunas",
  "No. Order",
  "Tipe",
  "Sumber",
  "Metode",
  "Kanal",
  "Status",
  "Subtotal",
  "Diskon",
  "Pajak",
  "Service Charge",
  "Total",
  "Refund Tunai",
];

export const exportOrdersCsv = async (outlet: OutletCtx, query: ReportRangeQuery) => {
  const r = resolveRange(outlet, query);
  const rows = await repo.paidOrderRows(r);
  const lines = [
    CSV_HEADER,
    ...rows.map((o) => [
      o.paidAt,
      o.orderNumber,
      o.orderType,
      o.source,
      o.method,
      o.online ? "Online" : "Kasir",
      o.status === "PAID" ? "Lunas" : "Refund",
      rp(o.subtotal),
      rp(o.discount),
      rp(o.tax),
      rp(o.serviceCharge),
      rp(o.total),
      rp(o.cashRefund),
    ]),
  ].map((cells) => cells.map(csvCell).join(","));
  return {
    filename: `penjualan-${r.from}-sd-${r.to}.csv`,
    // BOM di awal: Excel membaca UTF-8 dengan benar.
    content: `﻿${lines.join("\r\n")}\r\n`,
  };
};

// ---------------------------------------------------------------------------
// Perbandingan antar outlet (level business)
// ---------------------------------------------------------------------------

// Business tidak punya zona waktu sendiri: default "hari ini" memakai WIB.
// Rentang tanggal tetap dibaca menurut zona waktu masing-masing outlet.
export const BUSINESS_DEFAULT_TIMEZONE = "Asia/Jakarta";

export const getOutletComparison = async (businessId: string, query: ReportRangeQuery) => {
  const { from, to } = resolveDates(BUSINESS_DEFAULT_TIMEZONE, query);
  const rows = await repo.salesByOutlet(businessId, from, to);
  return {
    range: { from, to },
    outlets: rows.map((o) => ({
      outletId: o.outletId,
      name: o.name,
      code: o.code,
      timezone: o.timezone,
      active: o.active,
      orderCount: o.orderCount,
      sales: rp(o.sales),
      averageOrder: rp(o.orderCount ? roundIDR(money(o.sales).dividedBy(o.orderCount)) : 0),
      refunds: { count: o.refundCount, amount: rp(o.refundAmount) },
    })),
  };
};

// ---------------------------------------------------------------------------
// Mutasi stok barang jadi: awal + masuk - terjual + kembali - terbuang ± koreksi = akhir
// ---------------------------------------------------------------------------

export const getStockReport = async (outlet: OutletCtx, query: ReportRangeQuery) => {
  const r = resolveRange(outlet, query);
  return { range: rangeInfo(r), items: await repo.stockMutations(r) };
};

const STOCK_CSV_HEADER = [
  "Produk",
  "Varian",
  "SKU",
  "Stok Awal",
  "Barang Masuk",
  "Terjual",
  "Kembali",
  "Terbuang",
  "Koreksi",
  "Stok Akhir",
];

export const exportStockCsv = async (outlet: OutletCtx, query: ReportRangeQuery) => {
  const r = resolveRange(outlet, query);
  const lines = [
    STOCK_CSV_HEADER,
    ...(await repo.stockMutations(r)).map((i) => [
      i.productName,
      i.variantName ?? "",
      i.sku ?? "",
      i.opening,
      i.restock,
      i.sold,
      i.returned,
      i.waste,
      i.correction,
      i.closing,
    ]),
  ].map((cells) => cells.map(csvCell).join(","));
  return {
    filename: `stok-${r.from}-sd-${r.to}.csv`,
    content: `\uFEFF${lines.join("\r\n")}\r\n`,
  };
};
