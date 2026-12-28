import { prisma } from "../../config/prisma";
import { isSoldOut, isSoldOutToday, soldOutDateToday } from "../../lib/sold-out";
import { emitToCashier } from "../../realtime/socket";
import type { Prisma } from "../../generated/prisma/client";
import { writeAudit, type AuditMeta } from "../../lib/audit";
import { HttpError } from "../../lib/errors";
import { imageFileKeys, imageUrls, newImageKey, processImage } from "../../lib/image";
import { logger } from "../../lib/logger";
import { getStorage } from "../../lib/storage";
import { paginated } from "../../lib/pagination";
import { assertAllFound, ensureFound } from "../../lib/tenant-guard";
import type {
  CreateCategoryInput,
  CreateModifierGroupInput,
  CreateModifierOptionInput,
  CreateProductInput,
  CreateVariantInput,
  ListProductsQuery,
  OutletPriceInput,
  SoldOutInput,
  UpdateCategoryInput,
  UpdateModifierGroupInput,
  UpdateModifierOptionInput,
  UpdateProductInput,
  UpdateVariantInput,
} from "./catalog.schema";
import * as repo from "./catalog.repository";

type Tx = Prisma.TransactionClient;

// Konteks pemanggil: business tempat katalog berada + metadata audit.
export type Ctx = { businessId: string; meta: AuditMeta };
// Outlet yang sedang diakses (dari req.outlet).
export type OutletRef = { id: string; businessId: string; timezone: string };

// Semua perubahan katalog dicatat ke audit dengan pola yang sama.
const audit = (
  tx: Tx,
  ctx: Ctx,
  action: string,
  entity: string,
  entityId: string,
  oldValues: unknown,
  newValues: unknown,
  outletId?: string,
) =>
  writeAudit(tx, {
    ...ctx.meta,
    action,
    entity,
    entityId,
    businessId: ctx.businessId,
    ...(outletId ? { outletId } : {}),
    oldValues,
    newValues,
  });

// Respons produk: imageKey (internal) diganti `image: { small, large } | null`.
const withImage = <T extends { imageKey: string | null }>(product: T) => {
  const { imageKey, ...rest } = product;
  return { ...rest, image: imageUrls(imageKey) };
};

// categoryId di body harus milik business yang sama → kalau tidak, 400.
const assertCategoryInBusiness = async (
  tx: Tx,
  businessId: string,
  categoryId: string | null | undefined,
) => {
  if (!categoryId) return;
  const found = await repo.findCategoryById(tx, businessId, categoryId);
  assertAllFound("categoryId", [categoryId], found ? [found] : []);
};

// ---------------------------------------------------------------------------
// Category
// ---------------------------------------------------------------------------

export const listCategories = (businessId: string) =>
  repo.findCategories(businessId);

export const createCategory = (ctx: Ctx, input: CreateCategoryInput) =>
  prisma.$transaction(async (tx) => {
    const category = await repo.createCategory(tx, {
      ...input,
      businessId: ctx.businessId,
    });
    await audit(
      tx,
      ctx,
      "category.create",
      "Category",
      category.id,
      null,
      category,
    );
    return category;
  });

export const updateCategory = (
  ctx: Ctx,
  categoryId: string,
  input: UpdateCategoryInput,
) =>
  prisma.$transaction(async (tx) => {
    const before = ensureFound(
      await repo.findCategoryById(tx, ctx.businessId, categoryId),
    );
    const after = await repo.updateCategory(tx, categoryId, input);
    await audit(
      tx,
      ctx,
      "category.update",
      "Category",
      categoryId,
      before,
      after,
    );
    return after;
  });

// ---------------------------------------------------------------------------
// Product
// ---------------------------------------------------------------------------

export const listProducts = async (
  businessId: string,
  query: ListProductsQuery,
) => {
  const { items, total } = await repo.findProducts(businessId, query);
  return paginated(items.map(withImage), total, query);
};

export const getProduct = async (businessId: string, productId: string) =>
  withImage(
    ensureFound(await repo.findProductDetail(prisma, businessId, productId)),
  );

export const createProduct = (ctx: Ctx, input: CreateProductInput) =>
  prisma.$transaction(async (tx) => {
    await assertCategoryInBusiness(tx, ctx.businessId, input.categoryId);
    const product = await repo.createProduct(tx, {
      ...input,
      businessId: ctx.businessId,
    });
    await audit(
      tx,
      ctx,
      "product.create",
      "Product",
      product.id,
      null,
      product,
    );
    return withImage(product);
  });

export const updateProduct = (
  ctx: Ctx,
  productId: string,
  input: UpdateProductInput,
) =>
  prisma.$transaction(async (tx) => {
    const before = ensureFound(
      await repo.findProductById(tx, ctx.businessId, productId),
    );
    await assertCategoryInBusiness(tx, ctx.businessId, input.categoryId);
    const after = await repo.updateProduct(tx, productId, input);
    await audit(tx, ctx, "product.update", "Product", productId, before, after);
    return withImage(after);
  });

// Hapus file foto lama setelah database berubah. Gagal hapus tidak menggagalkan request:
// file yatim hanya memakan sedikit ruang, sedangkan foto yang sudah tersimpan tetap benar.
const deleteImageFiles = async (baseKey: string | null) => {
  if (!baseKey) return;
  const keys = imageFileKeys(baseKey).map((f) => f.key);
  try {
    await getStorage().delete(keys);
  } catch (err) {
    logger.warn({ err, keys }, "gagal menghapus file foto lama");
  }
};

// Upload foto produk: proses (validasi + WebP 2 ukuran) → simpan ke storage → ganti key
// di database → hapus file lama. Produk dicek dulu supaya file untuk produk business lain
// atau yang tidak ada tidak sempat diproses.
export const uploadProductImage = async (
  ctx: Ctx,
  productId: string,
  file: Buffer,
) => {
  const before = ensureFound(
    await repo.findProductById(prisma, ctx.businessId, productId),
  );
  const images = await processImage(file);

  const baseKey = newImageKey(`products/${productId}`);
  const files = imageFileKeys(baseKey);
  const storage = getStorage();
  let after;
  try {
    await Promise.all(
      files.map((f) => storage.put(f.key, images[f.size], "image/webp")),
    );
    after = await prisma.$transaction(async (tx) => {
      const { count } = await repo.swapProductImageKey(
        tx,
        ctx.businessId,
        productId,
        before.imageKey,
        baseKey,
      );
      if (count === 0) {
        throw new HttpError(
          409,
          "conflict",
          undefined,
          "Product image was changed by another request, try again",
        );
      }
      await audit(
        tx,
        ctx,
        "product.image.update",
        "Product",
        productId,
        { imageKey: before.imageKey },
        { imageKey: baseKey },
      );
      return ensureFound(
        await repo.findProductById(tx, ctx.businessId, productId),
      );
    });
  } catch (err) {
    // Database tidak jadi berubah → file baru tidak dipakai siapa pun.
    await deleteImageFiles(baseKey);
    throw err;
  }
  await deleteImageFiles(before.imageKey);
  return withImage(after);
};

// Hapus foto produk. Produk tanpa foto → tetap 200 (idempoten).
export const deleteProductImage = async (ctx: Ctx, productId: string) => {
  const before = ensureFound(
    await repo.findProductById(prisma, ctx.businessId, productId),
  );
  if (!before.imageKey) return withImage(before);
  await prisma.$transaction(async (tx) => {
    const { count } = await repo.swapProductImageKey(
      tx,
      ctx.businessId,
      productId,
      before.imageKey,
      null,
    );
    if (count === 0) {
      throw new HttpError(
        409,
        "conflict",
        undefined,
        "Product image was changed by another request, try again",
      );
    }
    await audit(
      tx,
      ctx,
      "product.image.delete",
      "Product",
      productId,
      { imageKey: before.imageKey },
      { imageKey: null },
    );
  });
  await deleteImageFiles(before.imageKey);
  return withImage({ ...before, imageKey: null });
};

export const setProductModifierGroups = (
  ctx: Ctx,
  productId: string,
  modifierGroupIds: string[],
) =>
  prisma.$transaction(async (tx) => {
    const before = ensureFound(
      await repo.findProductDetail(tx, ctx.businessId, productId),
    );

    // Semua group harus milik business yang sama.
    const found = await repo.findModifierGroupIds(
      tx,
      ctx.businessId,
      modifierGroupIds,
    );
    assertAllFound("modifierGroupIds", modifierGroupIds, found);

    await repo.replaceProductModifierGroups(tx, productId, modifierGroupIds);
    await audit(
      tx,
      ctx,
      "product.set-modifier-groups",
      "Product",
      productId,
      {
        modifierGroupIds: before.modifierGroups.map((g) => g.modifierGroup.id),
      },
      { modifierGroupIds },
    );
    return withImage(
      ensureFound(await repo.findProductDetail(tx, ctx.businessId, productId)),
    );
  });

// ---------------------------------------------------------------------------
// Variant
// ---------------------------------------------------------------------------

export const createVariant = (
  ctx: Ctx,
  productId: string,
  input: CreateVariantInput,
) =>
  prisma.$transaction(async (tx) => {
    ensureFound(await repo.findProductById(tx, ctx.businessId, productId));
    const variant = await repo.createVariant(tx, { ...input, productId });
    await audit(
      tx,
      ctx,
      "variant.create",
      "ProductVariant",
      variant.id,
      null,
      variant,
    );
    return variant;
  });

export const updateVariant = (
  ctx: Ctx,
  productId: string,
  variantId: string,
  input: UpdateVariantInput,
) =>
  prisma.$transaction(async (tx) => {
    const before = ensureFound(
      await repo.findVariantById(tx, ctx.businessId, productId, variantId),
    );
    const after = await repo.updateVariant(tx, variantId, input);
    await audit(
      tx,
      ctx,
      "variant.update",
      "ProductVariant",
      variantId,
      before,
      after,
    );
    return after;
  });

// ---------------------------------------------------------------------------
// Modifier group & option
// ---------------------------------------------------------------------------

export const listModifierGroups = (businessId: string) =>
  repo.findModifierGroups(businessId);

export const createModifierGroup = (
  ctx: Ctx,
  input: CreateModifierGroupInput,
) =>
  prisma.$transaction(async (tx) => {
    const group = await repo.createModifierGroup(tx, {
      ...input,
      businessId: ctx.businessId,
      required: input.minSelection > 0,
    });
    await audit(
      tx,
      ctx,
      "modifier-group.create",
      "ModifierGroup",
      group.id,
      null,
      group,
    );
    return group;
  });

export const updateModifierGroup = (
  ctx: Ctx,
  groupId: string,
  input: UpdateModifierGroupInput,
) =>
  prisma.$transaction(async (tx) => {
    const before = ensureFound(
      await repo.findModifierGroupById(tx, ctx.businessId, groupId),
    );

    // Partial update: validasi gabungan nilai lama + baru.
    const minSelection = input.minSelection ?? before.minSelection;
    const maxSelection = input.maxSelection ?? before.maxSelection;
    if (minSelection > maxSelection) {
      throw new HttpError(
        400,
        "validation_failed",
        { minSelection: ["minSelection tidak boleh lebih dari maxSelection"] },
        "Invalid Data",
      );
    }

    const after = await repo.updateModifierGroup(tx, groupId, {
      ...input,
      required: minSelection > 0,
    });
    const { options: _beforeOptions, ...beforeGroup } = before;
    const { options: _afterOptions, ...afterGroup } = after;
    await audit(
      tx,
      ctx,
      "modifier-group.update",
      "ModifierGroup",
      groupId,
      beforeGroup,
      afterGroup,
    );
    return after;
  });

export const createModifierOption = (
  ctx: Ctx,
  groupId: string,
  input: CreateModifierOptionInput,
) =>
  prisma.$transaction(async (tx) => {
    ensureFound(await repo.findModifierGroupById(tx, ctx.businessId, groupId));
    const option = await repo.createModifierOption(tx, {
      ...input,
      modifierGroupId: groupId,
    });
    await audit(
      tx,
      ctx,
      "modifier-option.create",
      "ModifierOption",
      option.id,
      null,
      option,
    );
    return option;
  });

export const updateModifierOption = (
  ctx: Ctx,
  groupId: string,
  optionId: string,
  input: UpdateModifierOptionInput,
) =>
  prisma.$transaction(async (tx) => {
    const before = ensureFound(
      await repo.findModifierOptionById(tx, ctx.businessId, groupId, optionId),
    );
    const after = await repo.updateModifierOption(tx, optionId, input);
    await audit(
      tx,
      ctx,
      "modifier-option.update",
      "ModifierOption",
      optionId,
      before,
      after,
    );
    return after;
  });

// ---------------------------------------------------------------------------
// Harga per outlet
// ---------------------------------------------------------------------------

export const listOutletProducts = (outlet: OutletRef) =>
  repo.findProductsWithOutletPrices(outlet.businessId, outlet.id);

// Produk dari business lain → 404 (sama seperti id yang tidak ada).
export const setOutletProductPrice = (
  outlet: OutletRef,
  productId: string,
  input: OutletPriceInput,
  meta: AuditMeta,
) =>
  prisma.$transaction(async (tx) => {
    ensureFound(await repo.findProductById(tx, outlet.businessId, productId));
    const price = await repo.upsertOutletProductPrice(
      tx,
      outlet.id,
      productId,
      input,
    );
    await audit(
      tx,
      { businessId: outlet.businessId, meta },
      "outlet-product.set-price",
      "OutletProduct",
      price.id,
      null,
      price,
      outlet.id,
    );
    return price;
  });

export const setOutletVariantPrice = (
  outlet: OutletRef,
  variantId: string,
  input: OutletPriceInput,
  meta: AuditMeta,
) =>
  prisma.$transaction(async (tx) => {
    ensureFound(
      await repo.findVariantInBusiness(tx, outlet.businessId, variantId),
    );
    const price = await repo.upsertOutletVariantPrice(
      tx,
      outlet.id,
      variantId,
      input,
    );
    await audit(
      tx,
      { businessId: outlet.businessId, meta },
      "outlet-variant.set-price",
      "OutletProductVariant",
      price.id,
      null,
      price,
      outlet.id,
    );
    return price;
  });

// ---------------------------------------------------------------------------
// Menu outlet (dipakai POS sekarang, dan menu QR publik di P3)
// ---------------------------------------------------------------------------

// Sisa stok (null = tidak dihitung) hanya untuk staf; menu publik cukup tahu habis / tidak.
const stockField = (
  row: { trackStock: boolean; stockQty: number },
  include: boolean,
): { stock?: number | null } =>
  include ? { stock: row.trackStock ? row.stockQty : null } : {};

export const getOutletMenu = async (
  outlet: OutletRef,
  { includeStock = false }: { includeStock?: boolean } = {},
) => {
  const [categories, products] = await Promise.all([
    repo.findMenuCategories(outlet.businessId),
    repo.findMenuProducts(outlet.businessId, outlet.id),
  ]);

  const items = products.flatMap((p) => {
    const hasVariants = p._count.variants > 0;
    const op = p.outletPrices[0]!;
    // Produk bervarian: stok dihitung per varian, stok di produk diabaikan.
    const productSoldOut = hasVariants
      ? isSoldOutToday(op.soldOutDate, outlet.timezone)
      : isSoldOut(op, outlet.timezone);
    const variants = p.variants.map((v) => ({
      id: v.id,
      name: v.name,
      price: v.outletPrices[0]!.price,
      // Produk habis → semua varian ikut habis.
      soldOut: productSoldOut || isSoldOut(v.outletPrices[0]!, outlet.timezone),
      ...stockField(v.outletPrices[0]!, includeStock),
    }));

    // Produk bervarian tapi belum ada varian yang diberi harga di outlet ini → belum bisa dijual.
    if (hasVariants && variants.length === 0) return [];

    const modifierGroups = p.modifierGroups
      .map((pm) => pm.modifierGroup)
      .filter((g) => g.options.length > 0);

    return [
      {
        id: p.id,
        name: p.name,
        description: p.description,
        image: imageUrls(p.imageKey),
        categoryId: p.categoryId,
        // Harga varian = absolut. Kalau produk punya varian, harga diambil dari varian.
        price: hasVariants ? null : p.outletPrices[0]!.price,
        // Habis hari ini: tetap tampil di menu, tapi tidak bisa dipesan.
        // Produk bervarian juga habis bila SEMUA variannya habis.
        soldOut: productSoldOut || (hasVariants && variants.every((v) => v.soldOut)),
        ...(hasVariants ? {} : stockField(op, includeStock)),
        variants,
        modifierGroups,
      },
    ];
  });

  type MenuSection = {
    id: string | null; // null = produk tanpa kategori
    name: string;
    description: string | null;
    products: typeof items;
  };

  const sections: MenuSection[] = categories
    .map((c) => ({
      ...c,
      products: items.filter((i) => i.categoryId === c.id),
    }))
    .filter((c) => c.products.length > 0);

  const uncategorized = items.filter((i) => i.categoryId === null);
  if (uncategorized.length > 0) {
    sections.push({
      id: null,
      name: "Lainnya",
      description: null,
      products: uncategorized,
    });
  }

  return { categories: sections };
};

// ---------------------------------------------------------------------------
// Tanda habis (berlaku sampai akhir hari bisnis outlet)
// ---------------------------------------------------------------------------

export type SoldOutChange = {
  productId: string;
  variantId: string | null; // null = seluruh produk
  soldOut: boolean;
  soldOutDate: Date | null;
};

// Dipakai juga oleh dapur (item tidak bisa dibuat): item bervarian → hanya variannya
// yang habis, selain itu produknya. null = belum dijual di outlet ini.
export const markSoldOutToday = async (
  tx: Tx,
  outlet: { id: string; timezone: string },
  item: { productId: string; variantId: string | null },
): Promise<SoldOutChange | null> => {
  const today = soldOutDateToday(outlet.timezone);
  if (item.variantId) {
    const ov = await repo.findOutletVariant(tx, outlet.id, item.variantId);
    if (!ov) return null;
    await repo.setOutletVariantSoldOutDate(tx, ov.id, today);
    return { productId: item.productId, variantId: item.variantId, soldOut: true, soldOutDate: today };
  }
  const op = await repo.findOutletProduct(tx, outlet.id, item.productId);
  if (!op) return null;
  await repo.setOutletProductSoldOutDate(tx, op.id, today);
  return { productId: item.productId, variantId: null, soldOut: true, soldOutDate: today };
};

// Event realtime ke layar kasir. Panggil SETELAH commit.
export const publishSoldOut = (outletId: string, change: SoldOutChange) =>
  emitToCashier(outletId, "menu:sold-out", change);

export const setOutletProductSoldOut = async (
  outlet: OutletRef,
  productId: string,
  input: SoldOutInput,
  meta: AuditMeta,
) => {
  const result = await prisma.$transaction(async (tx) => {
    const op = ensureFound(await repo.findOutletProduct(tx, outlet.id, productId));
    const updated = await repo.setOutletProductSoldOutDate(
      tx,
      op.id,
      input.soldOut ? soldOutDateToday(outlet.timezone) : null,
    );
    await audit(
      tx,
      { businessId: outlet.businessId, meta },
      input.soldOut ? "outlet-product.sold-out" : "outlet-product.available",
      "OutletProduct",
      op.id,
      { soldOutDate: op.soldOutDate },
      { soldOutDate: updated.soldOutDate },
      outlet.id,
    );
    return {
      productId,
      variantId: null,
      // Dinyalakan lagi padahal stok 0 → tetap habis sampai stok diisi.
      soldOut:
        updated.product._count.variants > 0
          ? isSoldOutToday(updated.soldOutDate, outlet.timezone)
          : isSoldOut(updated, outlet.timezone),
      soldOutDate: updated.soldOutDate,
    };
  });
  publishSoldOut(outlet.id, result);
  return result;
};

// Satu varian saja (mis. "Latte L habis"). Varian lain tetap bisa dipesan.
export const setOutletVariantSoldOut = async (
  outlet: OutletRef,
  variantId: string,
  input: SoldOutInput,
  meta: AuditMeta,
) => {
  const result = await prisma.$transaction(async (tx) => {
    const ov = ensureFound(await repo.findOutletVariant(tx, outlet.id, variantId));
    const updated = await repo.setOutletVariantSoldOutDate(
      tx,
      ov.id,
      input.soldOut ? soldOutDateToday(outlet.timezone) : null,
    );
    await audit(
      tx,
      { businessId: outlet.businessId, meta },
      input.soldOut ? "outlet-variant.sold-out" : "outlet-variant.available",
      "OutletProductVariant",
      ov.id,
      { soldOutDate: ov.soldOutDate },
      { soldOutDate: updated.soldOutDate },
      outlet.id,
    );
    return {
      productId: updated.variant.productId,
      variantId,
      // Dinyalakan lagi padahal stok 0 → tetap habis sampai stok diisi.
      soldOut: isSoldOut(updated, outlet.timezone),
      soldOutDate: updated.soldOutDate,
    };
  });
  publishSoldOut(outlet.id, result);
  return result;
};
