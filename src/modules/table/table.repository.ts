import { prisma } from "../../config/prisma";
import type { Prisma } from "../../generated/prisma/client";

// Semua query Prisma modul meja ada di sini.
// Pencarian by id SELALU ikut memfilter outletId.
type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

export const findTables = (outletId: string) =>
  prisma.restaurantTable.findMany({
    where: { outletId },
    orderBy: { name: "asc" },
  });

export const findTableById = (db: Db, outletId: string, tableId: string) =>
  db.restaurantTable.findFirst({ where: { id: tableId, outletId } });

export const createTable = (
  tx: Tx,
  data: Prisma.RestaurantTableUncheckedCreateInput,
) => tx.restaurantTable.create({ data });

export const updateTable = (
  tx: Tx,
  tableId: string,
  data: Prisma.RestaurantTableUncheckedUpdateInput,
) => tx.restaurantTable.update({ where: { id: tableId }, data });

// Untuk endpoint publik: meja + outlet + business sekaligus.
export const findTableByQrToken = (qrToken: string) =>
  prisma.restaurantTable.findUnique({
    where: { qrToken },
    select: {
      id: true,
      name: true,
      active: true,
      outlet: {
        select: {
          id: true,
          businessId: true,
          name: true,
          address: true,
          phone: true,
          timezone: true,
          active: true,
          business: { select: { name: true, active: true } },
        },
      },
    },
  });
