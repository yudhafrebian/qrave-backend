import { Router } from "express";
import { requireAuth } from "../../middlewares/requireAuth";
import {
  loadBusinessContext,
  loadOutletContext,
  requireBusinessRole,
  requireOutletRole,
} from "../../middlewares/tenant";
import { uploadLimiter } from "../../middlewares/rateLimit";
import { uploadSingleImage } from "../../middlewares/upload";
import { validateBody } from "../../middlewares/validate";
import * as controller from "./catalog.controller";
import {
  createCategorySchema,
  createModifierGroupSchema,
  createModifierOptionSchema,
  createProductSchema,
  createVariantSchema,
  outletPriceSchema,
  soldOutSchema,
  setProductModifierGroupsSchema,
  updateCategorySchema,
  updateModifierGroupSchema,
  updateModifierOptionSchema,
  updateProductSchema,
  updateVariantSchema,
} from "./catalog.schema";

// ---------------------------------------------------------------------------
// Katalog master: dikelola di level business (OWNER/ADMIN).
// Di-mount di /businesses → /businesses/:businessId/...
// ---------------------------------------------------------------------------
export const businessCatalogRouter = Router();

const b = [
  requireAuth,
  loadBusinessContext,
  requireBusinessRole("OWNER", "ADMIN"),
];

businessCatalogRouter.get(
  "/:businessId/categories",
  ...b,
  controller.ListCategories,
);
businessCatalogRouter.post(
  "/:businessId/categories",
  ...b,
  validateBody(createCategorySchema),
  controller.CreateCategory,
);
businessCatalogRouter.patch(
  "/:businessId/categories/:categoryId",
  ...b,
  validateBody(updateCategorySchema),
  controller.UpdateCategory,
);

businessCatalogRouter.get(
  "/:businessId/products",
  ...b,
  controller.ListProducts,
);
businessCatalogRouter.post(
  "/:businessId/products",
  ...b,
  validateBody(createProductSchema),
  controller.CreateProduct,
);
businessCatalogRouter.get(
  "/:businessId/products/:productId",
  ...b,
  controller.GetProduct,
);
businessCatalogRouter.patch(
  "/:businessId/products/:productId",
  ...b,
  validateBody(updateProductSchema),
  controller.UpdateProduct,
);
// Foto produk: multipart/form-data, field "image" (JPEG/PNG/WebP, maks 5 MB).
businessCatalogRouter.put(
  "/:businessId/products/:productId/image",
  uploadLimiter,
  ...b,
  uploadSingleImage("image"),
  controller.UploadProductImage,
);
businessCatalogRouter.delete(
  "/:businessId/products/:productId/image",
  ...b,
  controller.DeleteProductImage,
);
businessCatalogRouter.put(
  "/:businessId/products/:productId/modifier-groups",
  ...b,
  validateBody(setProductModifierGroupsSchema),
  controller.SetProductModifierGroups,
);

businessCatalogRouter.post(
  "/:businessId/products/:productId/variants",
  ...b,
  validateBody(createVariantSchema),
  controller.CreateVariant,
);
businessCatalogRouter.patch(
  "/:businessId/products/:productId/variants/:variantId",
  ...b,
  validateBody(updateVariantSchema),
  controller.UpdateVariant,
);

businessCatalogRouter.get(
  "/:businessId/modifier-groups",
  ...b,
  controller.ListModifierGroups,
);
businessCatalogRouter.post(
  "/:businessId/modifier-groups",
  ...b,
  validateBody(createModifierGroupSchema),
  controller.CreateModifierGroup,
);
businessCatalogRouter.patch(
  "/:businessId/modifier-groups/:groupId",
  ...b,
  validateBody(updateModifierGroupSchema),
  controller.UpdateModifierGroup,
);
businessCatalogRouter.post(
  "/:businessId/modifier-groups/:groupId/options",
  ...b,
  validateBody(createModifierOptionSchema),
  controller.CreateModifierOption,
);
businessCatalogRouter.patch(
  "/:businessId/modifier-groups/:groupId/options/:optionId",
  ...b,
  validateBody(updateModifierOptionSchema),
  controller.UpdateModifierOption,
);

// ---------------------------------------------------------------------------
// Harga & menu per outlet.
// Di-mount di /outlets → /outlets/:outletId/...
// ---------------------------------------------------------------------------
export const outletCatalogRouter = Router();

const o = [requireAuth, loadOutletContext];
const manager = requireOutletRole("MANAGER");

// Semua staf outlet: menu untuk dijual (POS).
outletCatalogRouter.get("/:outletId/menu", ...o, controller.GetOutletMenu);

// MANAGER ke atas: kelola harga & ketersediaan produk di outlet.
outletCatalogRouter.get(
  "/:outletId/products",
  ...o,
  manager,
  controller.ListOutletProducts,
);
outletCatalogRouter.put(
  "/:outletId/products/:productId/price",
  ...o,
  manager,
  validateBody(outletPriceSchema),
  controller.SetOutletProductPrice,
);
// Tandai habis / tersedia lagi: semua staf outlet yang melayani (kasir, dapur, manager).
outletCatalogRouter.put(
  "/:outletId/products/:productId/sold-out",
  ...o,
  requireOutletRole("MANAGER", "CASHIER", "KITCHEN_STAFF"),
  validateBody(soldOutSchema),
  controller.SetOutletProductSoldOut,
);
outletCatalogRouter.put(
  "/:outletId/variants/:variantId/sold-out",
  ...o,
  requireOutletRole("MANAGER", "CASHIER", "KITCHEN_STAFF"),
  validateBody(soldOutSchema),
  controller.SetOutletVariantSoldOut,
);
outletCatalogRouter.put(
  "/:outletId/variants/:variantId/price",
  ...o,
  manager,
  validateBody(outletPriceSchema),
  controller.SetOutletVariantPrice,
);
