import { prisma } from "../../config/prisma";
import type { Prisma } from "../../generated/prisma/client";
import { toSkipTake } from "../../lib/pagination";
import type { ListProductsQuery } from "./catalog.schema";

// Semua query Prisma modul katalog ada di sini.
// ATURAN: setiap pencarian by id SELALU ikut memfilter businessId,
// supaya id milik business lain dianggap tidak ada.
type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

// ---------------------------------------------------------------------------
// Category
// ---------------------------------------------------------------------------

export const findCategories = (businessId: string) =>
  prisma.category.findMany({
    where: { businessId },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });

export const findCategoryById = (
  db: Db,
  businessId: string,
  categoryId: string,
) => db.category.findFirst({ where: { id: categoryId, businessId } });

export const createCategory = (
  tx: Tx,
  data: Prisma.CategoryUncheckedCreateInput,
) => tx.category.create({ data });

export const updateCategory = (
  tx: Tx,
  categoryId: string,
  data: Prisma.CategoryUncheckedUpdateInput,
) => tx.category.update({ where: { id: categoryId }, data });

// ---------------------------------------------------------------------------
// Product
// ---------------------------------------------------------------------------

const productListSelect = {
  id: true,
  name: true,
  sku: true,
  imageKey: true,
  active: true,
  categoryId: true,
  category: { select: { id: true, name: true } },
  _count: { select: { variants: true } },
} satisfies Prisma.ProductSelect;

export const findProducts = async (
  businessId: string,
  query: ListProductsQuery,
) => {
  const where: Prisma.ProductWhereInput = {
    businessId,
    ...(query.categoryId ? { categoryId: query.categoryId } : {}),
    ...(query.active !== undefined ? { active: query.active } : {}),
    ...(query.search
      ? {
          OR: [
            { name: { contains: query.search, mode: "insensitive" } },
            { sku: { contains: query.search, mode: "insensitive" } },
          ],
        }
      : {}),
  };
  const [items, total] = await prisma.$transaction([
    prisma.product.findMany({
      where,
      select: productListSelect,
      orderBy: { name: "asc" },
      ...toSkipTake(query),
    }),
    prisma.product.count({ where }),
  ]);
  return { items, total };
};

// Detail lengkap: varian + modifier group yang terpasang.
export const findProductDetail = (
  db: Db,
  businessId: string,
  productId: string,
) =>
  db.product.findFirst({
    where: { id: productId, businessId },
    include: {
      category: { select: { id: true, name: true } },
      variants: { orderBy: [{ sortOrder: "asc" }, { name: "asc" }] },
      modifierGroups: {
        orderBy: { sortOrder: "asc" },
        select: {
          sortOrder: true,
          modifierGroup: { select: { id: true, name: true, active: true } },
        },
      },
    },
  });

export const findProductById = (
  db: Db,
  businessId: string,
  productId: string,
) => db.product.findFirst({ where: { id: productId, businessId } });

export const createProduct = (
  tx: Tx,
  data: Prisma.ProductUncheckedCreateInput,
) => tx.product.create({ data });

export const updateProduct = (
  tx: Tx,
  productId: string,
  data: Prisma.ProductUncheckedUpdateInput,
) => tx.product.update({ where: { id: productId }, data });

// Ganti foto hanya bila foto lama masih sama dengan yang dibaca sebelumnya
// (upload paralel → yang kalah mendapat count 0, bukan menimpa diam-diam).
export const swapProductImageKey = (
  tx: Tx,
  businessId: string,
  productId: string,
  expectedKey: string | null,
  imageKey: string | null,
) =>
  tx.product.updateMany({
    where: { id: productId, businessId, imageKey: expectedKey },
    data: { imageKey },
  });

// Ganti seluruh daftar modifier group sebuah produk; sortOrder = urutan array.
export const replaceProductModifierGroups = async (
  tx: Tx,
  productId: string,
  modifierGroupIds: string[],
) => {
  await tx.productModifierGroup.deleteMany({ where: { productId } });
  if (modifierGroupIds.length === 0) return;
  await tx.productModifierGroup.createMany({
    data: modifierGroupIds.map((modifierGroupId, index) => ({
      productId,
      modifierGroupId,
      sortOrder: index,
    })),
  });
};

// ---------------------------------------------------------------------------
// Variant
// ---------------------------------------------------------------------------

export const findVariantById = (
  db: Db,
  businessId: string,
  productId: string,
  variantId: string,
) =>
  db.productVariant.findFirst({
    where: { id: variantId, productId, product: { businessId } },
  });

// Untuk harga per outlet: varian cukup dicari lewat business.
export const findVariantInBusiness = (
  db: Db,
  businessId: string,
  variantId: string,
) =>
  db.productVariant.findFirst({
    where: { id: variantId, product: { businessId } },
  });

export const createVariant = (
  tx: Tx,
  data: Prisma.ProductVariantUncheckedCreateInput,
) => tx.productVariant.create({ data });

export const updateVariant = (
  tx: Tx,
  variantId: string,
  data: Prisma.ProductVariantUncheckedUpdateInput,
) => tx.productVariant.update({ where: { id: variantId }, data });

// ---------------------------------------------------------------------------
// Modifier group & option
// ---------------------------------------------------------------------------

const optionOrder = [
  { sortOrder: "asc" },
  { name: "asc" },
] satisfies Prisma.ModifierOptionOrderByWithRelationInput[];

export const findModifierGroups = (businessId: string) =>
  prisma.modifierGroup.findMany({
    where: { businessId },
    orderBy: { name: "asc" },
    include: { options: { orderBy: optionOrder } },
  });

export const findModifierGroupById = (
  db: Db,
  businessId: string,
  groupId: string,
) =>
  db.modifierGroup.findFirst({
    where: { id: groupId, businessId },
    include: { options: { orderBy: optionOrder } },
  });

export const findModifierGroupIds = (
  db: Db,
  businessId: string,
  ids: string[],
) =>
  db.modifierGroup.findMany({
    where: { id: { in: ids }, businessId },
    select: { id: true },
  });

export const createModifierGroup = (
  tx: Tx,
  data: Prisma.ModifierGroupUncheckedCreateInput,
) => tx.modifierGroup.create({ data, include: { options: true } });

export const updateModifierGroup = (
  tx: Tx,
  groupId: string,
  data: Prisma.ModifierGroupUncheckedUpdateInput,
) =>
  tx.modifierGroup.update({
    where: { id: groupId },
    data,
    include: { options: { orderBy: optionOrder } },
  });

export const findModifierOptionById = (
  db: Db,
  businessId: string,
  groupId: string,
  optionId: string,
) =>
  db.modifierOption.findFirst({
    where: {
      id: optionId,
      modifierGroupId: groupId,
      modifierGroup: { businessId },
    },
  });

export const createModifierOption = (
  tx: Tx,
  data: Prisma.ModifierOptionUncheckedCreateInput,
) => tx.modifierOption.create({ data });

export const updateModifierOption = (
  tx: Tx,
  optionId: string,
  data: Prisma.ModifierOptionUncheckedUpdateInput,
) => tx.modifierOption.update({ where: { id: optionId }, data });

// ---------------------------------------------------------------------------
// Harga per outlet
// ---------------------------------------------------------------------------

export const upsertOutletProductPrice = (
  tx: Tx,
  outletId: string,
  productId: string,
  data: { price: number; active: boolean },
) =>
  tx.outletProduct.upsert({
    where: { outletId_productId: { outletId, productId } },
    update: data,
    create: { outletId, productId, ...data },
  });

export const upsertOutletVariantPrice = (
  tx: Tx,
  outletId: string,
  variantId: string,
  data: { price: number; active: boolean },
) =>
  tx.outletProductVariant.upsert({
    where: { outletId_variantId: { outletId, variantId } },
    update: data,
    create: { outletId, variantId, ...data },
  });

// Daftar kelola harga: semua produk aktif business + harga di outlet ini (bisa null).
export const findProductsWithOutletPrices = (
  businessId: string,
  outletId: string,
) =>
  prisma.product.findMany({
    where: { businessId, active: true },
    orderBy: { name: "asc" },
    select: {
      id: true,
      name: true,
      sku: true,
      category: { select: { id: true, name: true } },
      outletPrices: {
        where: { outletId },
        select: { price: true, active: true },
      },
      variants: {
        where: { active: true },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
        select: {
          id: true,
          name: true,
          outletPrices: {
            where: { outletId },
            select: { price: true, active: true },
          },
        },
      },
    },
  });

// ---------------------------------------------------------------------------
// Menu (untuk dijual di outlet)
// ---------------------------------------------------------------------------

export const findMenuCategories = (businessId: string) =>
  prisma.category.findMany({
    where: { businessId, active: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    select: { id: true, name: true, description: true },
  });

// Produk yang tampil di menu: aktif, kategorinya aktif (atau tanpa kategori),
// dan sudah diaktifkan + diberi harga di outlet ini.
export const findMenuProducts = (businessId: string, outletId: string) =>
  prisma.product.findMany({
    where: {
      businessId,
      active: true,
      outletPrices: { some: { outletId, active: true } },
      OR: [{ categoryId: null }, { category: { active: true } }],
    },
    orderBy: { name: "asc" },
    select: {
      id: true,
      name: true,
      description: true,
      imageKey: true,
      categoryId: true,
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
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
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
        orderBy: { sortOrder: "asc" },
        select: {
          modifierGroup: {
            select: {
              id: true,
              name: true,
              minSelection: true,
              maxSelection: true,
              required: true,
              options: {
                where: { active: true },
                orderBy: optionOrder,
                select: { id: true, name: true, priceAdjustment: true },
              },
            },
          },
        },
      },
    },
  });

// ---------------------------------------------------------------------------
// Tanda habis per outlet
// ---------------------------------------------------------------------------

const outletProductState = {
  id: true,
  productId: true,
  soldOutDate: true,
  trackStock: true,
  stockQty: true,
  product: { select: { _count: { select: { variants: { where: { active: true } } } } } },
} satisfies Prisma.OutletProductSelect;

export const findOutletProduct = (db: Db, outletId: string, productId: string) =>
  db.outletProduct.findUnique({
    where: { outletId_productId: { outletId, productId } },
    select: outletProductState,
  });

export const setOutletProductSoldOutDate = (
  tx: Tx,
  id: string,
  soldOutDate: Date | null,
) =>
  tx.outletProduct.update({
    where: { id },
    data: { soldOutDate },
    select: outletProductState,
  });

export const findOutletVariant = (db: Db, outletId: string, variantId: string) =>
  db.outletProductVariant.findUnique({
    where: { outletId_variantId: { outletId, variantId } },
    select: {
      id: true,
      variantId: true,
      soldOutDate: true,
      trackStock: true,
      stockQty: true,
      variant: { select: { productId: true } },
    },
  });

export const setOutletVariantSoldOutDate = (
  tx: Tx,
  id: string,
  soldOutDate: Date | null,
) =>
  tx.outletProductVariant.update({
    where: { id },
    data: { soldOutDate },
    select: {
      id: true,
      variantId: true,
      soldOutDate: true,
      trackStock: true,
      stockQty: true,
      variant: { select: { productId: true } },
    },
  });
