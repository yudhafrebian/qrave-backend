import { prisma } from "../../config/prisma";
import { Prisma } from "../../generated/prisma/client";

// Laporan pakai SQL mentah: perlu GROUP BY tanggal/jam menurut zona waktu outlet,
// yang tidak bisa dilakukan groupBy Prisma.
//
// Kolom DateTime disimpan sebagai TIMESTAMP (UTC) tanpa zona waktu:
//   kolom AT TIME ZONE 'UTC' AT TIME ZONE <tz>  → jam lokal outlet
//   (tanggal lokal)::timestamp AT TIME ZONE <tz> AT TIME ZONE 'UTC' → batas dalam UTC

export type ReportRange = {
  outletId: string;
  timezone: string;
  from: string; // YYYY-MM-DD, inklusif
  to: string; // YYYY-MM-DD, inklusif
};

// `column` berada di antara 00.00 tanggal `from` dan 24.00 tanggal `to` menurut zona `tz`.
// `tz` berupa SQL: nilai parameter, atau kolom (mis. timezone tiap outlet).
// Bentuk ini tetap bisa memakai index pada kolomnya.
const between = (column: Prisma.Sql, from: string, to: string, tz: Prisma.Sql) => Prisma.sql`
  ${column} >= ((${from}::date)::timestamp AT TIME ZONE ${tz}) AT TIME ZONE 'UTC'
  AND ${column} < ((${to}::date + 1)::timestamp AT TIME ZONE ${tz}) AT TIME ZONE 'UTC'`;

const inRange = (column: Prisma.Sql, r: ReportRange) =>
  between(column, r.from, r.to, Prisma.sql`${r.timezone}`);

type PaymentStatus = "PAID" | "REFUNDED";
const statusIn = (statuses: PaymentStatus[]) =>
  Prisma.join(statuses.map((s) => Prisma.sql`${s}::"PaymentStatus"`));

// Penjualan = pembayaran berstatus PAID, dihitung pada tanggal lunasnya.
// Satu order paling banyak punya satu pembayaran PAID.
const paidIn = (r: ReportRange, statuses: PaymentStatus[] = ["PAID"]) => Prisma.sql`
  p."outletId" = ${r.outletId}::uuid
  AND p."status" IN (${statusIn(statuses)})
  AND ${inRange(Prisma.sql`p."paidAt"`, r)}`;

// Jam lokal outlet dari kolom TIMESTAMP UTC.
const local = (column: Prisma.Sql, r: ReportRange) =>
  Prisma.sql`(${column} AT TIME ZONE 'UTC') AT TIME ZONE ${r.timezone}`;

type Num = Prisma.Decimal | string | number;

export const salesTotals = async (r: ReportRange) => {
  const [row] = await prisma.$queryRaw<
    {
      orderCount: number;
      subtotal: Num;
      discount: Num;
      tax: Num;
      serviceCharge: Num;
      total: Num;
    }[]
  >`
    SELECT COUNT(*)::int AS "orderCount",
           COALESCE(SUM(o."subtotal"), 0) AS "subtotal",
           COALESCE(SUM(o."discountAmount"), 0) AS "discount",
           COALESCE(SUM(o."taxAmount"), 0) AS "tax",
           COALESCE(SUM(o."serviceChargeAmount"), 0) AS "serviceCharge",
           COALESCE(SUM(p."amount"), 0) AS "total"
    FROM "Payment" p
    JOIN "Order" o ON o."id" = p."orderId"
    WHERE ${paidIn(r)}`;
  return row!;
};

// Pembayaran yang lunas di rentang ini lalu di-refund (kasir atau dashboard gateway).
export const refundTotals = async (r: ReportRange) => {
  const [row] = await prisma.$queryRaw<{ count: number; amount: Num }[]>`
    SELECT COUNT(*)::int AS "count", COALESCE(SUM(p."amount"), 0) AS "amount"
    FROM "Payment" p
    WHERE ${paidIn(r, ["REFUNDED"])}`;
  return row!;
};

// Refund tunai di kasir (item batal setelah lunas), dihitung pada tanggal refund-nya.
export const cashRefundTotals = async (r: ReportRange) => {
  const [row] = await prisma.$queryRaw<{ count: number; amount: Num }[]>`
    SELECT COUNT(*)::int AS "count", COALESCE(SUM(cr."amount"), 0) AS "amount"
    FROM "CashRefund" cr
    WHERE cr."outletId" = ${r.outletId}::uuid
      AND ${inRange(Prisma.sql`cr."createdAt"`, r)}`;
  return row!;
};

// Order dibatalkan sebelum lunas (yang batal karena refund sudah dihitung di refund).
export const countCancelledOrders = async (r: ReportRange) => {
  const [row] = await prisma.$queryRaw<{ count: number }[]>`
    SELECT COUNT(*)::int AS "count"
    FROM "Order" o
    WHERE o."outletId" = ${r.outletId}::uuid
      AND o."status" = 'CANCELLED'::"OrderStatus"
      AND ${inRange(Prisma.sql`o."createdAt"`, r)}
      AND NOT EXISTS (
        SELECT 1 FROM "Payment" p
        WHERE p."orderId" = o."id"
          AND p."status" IN ('PAID'::"PaymentStatus", 'REFUNDED'::"PaymentStatus")
      )`;
  return row!.count;
};

// Per metode bayar. online = lewat payment gateway (provider terisi), selain itu dicatat kasir.
export const salesByPaymentMethod = (r: ReportRange) =>
  prisma.$queryRaw<
    { method: string; online: boolean; orderCount: number; amount: Num }[]
  >`
    SELECT p."method"::text AS "method",
           (p."provider" IS NOT NULL) AS "online",
           COUNT(*)::int AS "orderCount",
           SUM(p."amount") AS "amount"
    FROM "Payment" p
    WHERE ${paidIn(r)}
    GROUP BY 1, 2
    ORDER BY 4 DESC, 1`;

// Hanya tanggal yang ada penjualannya; tanggal kosong diisi di service.
export const salesByDay = (r: ReportRange) =>
  prisma.$queryRaw<{ date: string; orderCount: number; sales: Num }[]>`
    SELECT to_char(${local(Prisma.sql`p."paidAt"`, r)}, 'YYYY-MM-DD') AS "date",
           COUNT(*)::int AS "orderCount",
           SUM(p."amount") AS "sales"
    FROM "Payment" p
    WHERE ${paidIn(r)}
    GROUP BY 1
    ORDER BY 1`;

// Dikelompokkan per produk (semua varian digabung). Produk yang sudah dihapus
// (productId null) dikelompokkan per nama snapshot-nya.
// sales = subtotal item (harga × jumlah, termasuk modifier), sebelum diskon/pajak order.
export const topProducts = (r: ReportRange, limit: number) =>
  prisma.$queryRaw<
    { productId: string | null; name: string; quantity: number; sales: Num }[]
  >`
    SELECT oi."productId" AS "productId",
           (ARRAY_AGG(oi."productName" ORDER BY oi."createdAt" DESC))[1] AS "name",
           SUM(oi."quantity")::int AS "quantity",
           SUM(oi."subtotal") AS "sales"
    FROM "OrderItem" oi
    JOIN "Payment" p ON p."orderId" = oi."orderId"
    WHERE ${paidIn(r)}
      AND oi."voidedAt" IS NULL
    GROUP BY oi."productId", CASE WHEN oi."productId" IS NULL THEN oi."productName" END
    ORDER BY 3 DESC, 4 DESC, 2
    LIMIT ${limit}`;

// ---------------------------------------------------------------------------
// Laporan lanjutan (paket dengan fitur advancedReports)
// ---------------------------------------------------------------------------

// Hanya jam yang ada penjualannya; jam kosong diisi di service.
export const salesByHour = (r: ReportRange) =>
  prisma.$queryRaw<{ hour: number; orderCount: number; sales: Num }[]>`
    SELECT EXTRACT(HOUR FROM ${local(Prisma.sql`p."paidAt"`, r)})::int AS "hour",
           COUNT(*)::int AS "orderCount",
           SUM(p."amount") AS "sales"
    FROM "Payment" p
    WHERE ${paidIn(r)}
    GROUP BY 1
    ORDER BY 1`;

// Kategori = kategori produk SAAT INI (OrderItem tidak menyimpan snapshot kategori).
// Produk tanpa kategori / sudah dihapus → categoryId null.
export const salesByCategory = (r: ReportRange) =>
  prisma.$queryRaw<
    { categoryId: string | null; name: string | null; quantity: number; sales: Num }[]
  >`
    SELECT c."id" AS "categoryId",
           c."name" AS "name",
           SUM(oi."quantity")::int AS "quantity",
           SUM(oi."subtotal") AS "sales"
    FROM "OrderItem" oi
    JOIN "Payment" p ON p."orderId" = oi."orderId"
    LEFT JOIN "Product" pr ON pr."id" = oi."productId"
    LEFT JOIN "Category" c ON c."id" = pr."categoryId"
    WHERE ${paidIn(r)}
      AND oi."voidedAt" IS NULL
    GROUP BY c."id", c."name"
    ORDER BY 4 DESC, 2 NULLS LAST`;

// Baris ekspor CSV: pembayaran lunas + yang kemudian di-refund, urut waktu lunas.
export const paidOrderRows = (r: ReportRange) =>
  prisma.$queryRaw<
    {
      paidAt: string;
      orderNumber: string;
      orderType: string;
      source: string;
      method: string;
      online: boolean;
      status: PaymentStatus;
      subtotal: Num;
      discount: Num;
      tax: Num;
      serviceCharge: Num;
      total: Num;
      cashRefund: Num;
    }[]
  >`
    SELECT to_char(${local(Prisma.sql`p."paidAt"`, r)}, 'YYYY-MM-DD HH24:MI') AS "paidAt",
           o."orderNumber" AS "orderNumber",
           o."orderType"::text AS "orderType",
           o."source"::text AS "source",
           p."method"::text AS "method",
           (p."provider" IS NOT NULL) AS "online",
           p."status"::text AS "status",
           o."subtotal" AS "subtotal",
           o."discountAmount" AS "discount",
           o."taxAmount" AS "tax",
           o."serviceChargeAmount" AS "serviceCharge",
           p."amount" AS "total",
           o."refundedAmount" AS "cashRefund"
    FROM "Payment" p
    JOIN "Order" o ON o."id" = p."orderId"
    WHERE ${paidIn(r, ["PAID", "REFUNDED"])}
    ORDER BY p."paidAt", o."orderNumber"`;

// Perbandingan antar outlet satu business. Rentang tanggal dibaca menurut
// zona waktu MASING-MASING outlet. Outlet tanpa penjualan tetap muncul (0).
export const salesByOutlet = (businessId: string, from: string, to: string) =>
  prisma.$queryRaw<
    {
      outletId: string;
      name: string;
      code: string;
      timezone: string;
      active: boolean;
      orderCount: number;
      sales: Num;
      refundCount: number;
      refundAmount: Num;
    }[]
  >`
    SELECT ot."id" AS "outletId",
           ot."name" AS "name",
           ot."code" AS "code",
           ot."timezone" AS "timezone",
           ot."active" AS "active",
           COUNT(p."id") FILTER (WHERE p."status" = 'PAID'::"PaymentStatus")::int AS "orderCount",
           COALESCE(SUM(p."amount") FILTER (WHERE p."status" = 'PAID'::"PaymentStatus"), 0) AS "sales",
           COUNT(p."id") FILTER (WHERE p."status" = 'REFUNDED'::"PaymentStatus")::int AS "refundCount",
           COALESCE(SUM(p."amount") FILTER (WHERE p."status" = 'REFUNDED'::"PaymentStatus"), 0) AS "refundAmount"
    FROM "Outlet" ot
    LEFT JOIN "Payment" p
      ON p."outletId" = ot."id"
     AND p."status" IN (${statusIn(["PAID", "REFUNDED"])})
     AND ${between(Prisma.sql`p."paidAt"`, from, to, Prisma.sql`ot."timezone"`)}
    WHERE ot."businessId" = ${businessId}::uuid
    GROUP BY ot."id"
    ORDER BY 7 DESC, ot."name"`;
