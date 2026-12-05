import z from "zod";
import { paginationQuerySchema } from "../../lib/pagination";
import { moneyAmountSchema } from "../../lib/validation";

const name = z.string().trim().min(1).max(100);
const productName = z.string().trim().min(1).max(150);
const description = z.string().trim().min(1).max(1000);
const sortOrder = z.number().int().min(0).max(100_000);
const sku = z.string().trim().toUpperCase().min(1).max(50);
const imageUrl = z.url().max(500);

const nonEmpty = (v: object) => Object.keys(v).length > 0;
const nonEmptyMessage = { message: "Minimal satu field diisi" };

// ---------------------------------------------------------------------------
// Category
// ---------------------------------------------------------------------------

export const createCategorySchema = z.object({
  name,
  description: description.optional(),
  sortOrder: sortOrder.default(0),
});

export const updateCategorySchema = z
  .object({
    name,
    description: description.nullable(),
    sortOrder,
    active: z.boolean(),
  })
  .partial()
  .refine(nonEmpty, nonEmptyMessage);

// ---------------------------------------------------------------------------
// Product
// ---------------------------------------------------------------------------

export const createProductSchema = z.object({
  name: productName,
  description: description.optional(),
  sku: sku.optional(),
  imageUrl: imageUrl.optional(),
  categoryId: z.uuid().nullish(),
});

export const updateProductSchema = z
  .object({
    name: productName,
    description: description.nullable(),
    sku: sku.nullable(),
    imageUrl: imageUrl.nullable(),
    categoryId: z.uuid().nullable(),
    active: z.boolean(),
  })
  .partial()
  .refine(nonEmpty, nonEmptyMessage);

export const listProductsQuerySchema = paginationQuerySchema.extend({
  search: z.string().trim().min(1).max(100).optional(),
  categoryId: z.uuid().optional(),
  active: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
});

// Urutan array = urutan tampil di menu. [] = lepas semua modifier group.
export const setProductModifierGroupsSchema = z.object({
  modifierGroupIds: z
    .array(z.uuid())
    .max(20)
    .refine(
      (ids) => new Set(ids).size === ids.length,
      "Tidak boleh ada id duplikat",
    ),
});

// ---------------------------------------------------------------------------
// Variant
// ---------------------------------------------------------------------------

export const createVariantSchema = z.object({
  name,
  sku: sku.optional(),
  sortOrder: sortOrder.default(0),
});

export const updateVariantSchema = z
  .object({ name, sku: sku.nullable(), sortOrder, active: z.boolean() })
  .partial()
  .refine(nonEmpty, nonEmptyMessage);

// ---------------------------------------------------------------------------
// Modifier group & option
// ---------------------------------------------------------------------------

const selection = z.number().int().min(0).max(50);

// required tidak dikirim client: diturunkan dari minSelection > 0.
export const createModifierGroupSchema = z
  .object({
    name,
    minSelection: selection.default(0),
    maxSelection: selection.min(1).default(1),
  })
  .refine((v) => v.minSelection <= v.maxSelection, {
    message: "minSelection tidak boleh lebih dari maxSelection",
    path: ["minSelection"],
  });

// min <= max dicek di service (gabungan nilai lama + baru).
export const updateModifierGroupSchema = z
  .object({
    name,
    minSelection: selection,
    maxSelection: selection.min(1),
    active: z.boolean(),
  })
  .partial()
  .refine(nonEmpty, nonEmptyMessage);

export const createModifierOptionSchema = z.object({
  name,
  priceAdjustment: moneyAmountSchema.default(0),
  sortOrder: sortOrder.default(0),
});

export const updateModifierOptionSchema = z
  .object({
    name,
    priceAdjustment: moneyAmountSchema,
    sortOrder,
    active: z.boolean(),
  })
  .partial()
  .refine(nonEmpty, nonEmptyMessage);

// ---------------------------------------------------------------------------
// Harga per outlet
// ---------------------------------------------------------------------------

export const outletPriceSchema = z.object({
  price: moneyAmountSchema,
  active: z.boolean().default(true),
});

export type CreateCategoryInput = z.infer<typeof createCategorySchema>;
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;
export type CreateProductInput = z.infer<typeof createProductSchema>;
export type UpdateProductInput = z.infer<typeof updateProductSchema>;
export type ListProductsQuery = z.infer<typeof listProductsQuerySchema>;
export type CreateVariantInput = z.infer<typeof createVariantSchema>;
export type UpdateVariantInput = z.infer<typeof updateVariantSchema>;
export type CreateModifierGroupInput = z.infer<
  typeof createModifierGroupSchema
>;
export type UpdateModifierGroupInput = z.infer<
  typeof updateModifierGroupSchema
>;
export type CreateModifierOptionInput = z.infer<
  typeof createModifierOptionSchema
>;
export type UpdateModifierOptionInput = z.infer<
  typeof updateModifierOptionSchema
>;
export type OutletPriceInput = z.infer<typeof outletPriceSchema>;

// Tandai produk habis hari ini (true) atau tersedia lagi (false) di satu outlet.
export const soldOutSchema = z.object({ soldOut: z.boolean() });
export type SoldOutInput = z.infer<typeof soldOutSchema>;
