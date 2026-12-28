import type { Request, Response } from "express";
import { auditMetaFromReq } from "../../lib/audit";
import { parseIdOr404, parseOrThrow } from "../../lib/validation";
import { listProductsQuerySchema } from "./catalog.schema";
import * as service from "./catalog.service";

// req.business! / req.outlet! aman: dijamin oleh loadBusinessContext / loadOutletContext di route.

const ctxFrom = (req: Request): service.Ctx => ({
  businessId: req.business!.id,
  meta: auditMetaFromReq(req),
});

const outletFrom = (req: Request): service.OutletRef => ({
  id: req.outlet!.id,
  businessId: req.outlet!.businessId,
  timezone: req.outlet!.timezone,
});

const ok = (res: Response, data: unknown, status = 200) =>
  res.status(status).send({ success: true, data });

// ---------------------------------------------------------------------------
// Category
// ---------------------------------------------------------------------------

export const ListCategories = async (req: Request, res: Response) => {
  ok(res, await service.listCategories(req.business!.id));
};

export const CreateCategory = async (req: Request, res: Response) => {
  ok(res, await service.createCategory(ctxFrom(req), req.body), 201);
};

export const UpdateCategory = async (req: Request, res: Response) => {
  const categoryId = parseIdOr404(req.params.categoryId);
  ok(res, await service.updateCategory(ctxFrom(req), categoryId, req.body));
};

// ---------------------------------------------------------------------------
// Product
// ---------------------------------------------------------------------------

export const ListProducts = async (req: Request, res: Response) => {
  const query = parseOrThrow(listProductsQuerySchema, req.query);
  const result = await service.listProducts(req.business!.id, query);
  res
    .status(200)
    .send({ success: true, data: result.items, meta: result.meta });
};

export const GetProduct = async (req: Request, res: Response) => {
  const productId = parseIdOr404(req.params.productId);
  ok(res, await service.getProduct(req.business!.id, productId));
};

export const CreateProduct = async (req: Request, res: Response) => {
  ok(res, await service.createProduct(ctxFrom(req), req.body), 201);
};

export const UpdateProduct = async (req: Request, res: Response) => {
  const productId = parseIdOr404(req.params.productId);
  ok(res, await service.updateProduct(ctxFrom(req), productId, req.body));
};

export const UploadProductImage = async (req: Request, res: Response) => {
  const productId = parseIdOr404(req.params.productId);
  // req.file! aman: dijamin oleh uploadSingleImage di route.
  ok(
    res,
    await service.uploadProductImage(ctxFrom(req), productId, req.file!.buffer),
  );
};

export const DeleteProductImage = async (req: Request, res: Response) => {
  const productId = parseIdOr404(req.params.productId);
  ok(res, await service.deleteProductImage(ctxFrom(req), productId));
};

export const SetProductModifierGroups = async (req: Request, res: Response) => {
  const productId = parseIdOr404(req.params.productId);
  ok(
    res,
    await service.setProductModifierGroups(
      ctxFrom(req),
      productId,
      req.body.modifierGroupIds,
    ),
  );
};

// ---------------------------------------------------------------------------
// Variant
// ---------------------------------------------------------------------------

export const CreateVariant = async (req: Request, res: Response) => {
  const productId = parseIdOr404(req.params.productId);
  ok(res, await service.createVariant(ctxFrom(req), productId, req.body), 201);
};

export const UpdateVariant = async (req: Request, res: Response) => {
  const productId = parseIdOr404(req.params.productId);
  const variantId = parseIdOr404(req.params.variantId);
  ok(
    res,
    await service.updateVariant(ctxFrom(req), productId, variantId, req.body),
  );
};

// ---------------------------------------------------------------------------
// Modifier group & option
// ---------------------------------------------------------------------------

export const ListModifierGroups = async (req: Request, res: Response) => {
  ok(res, await service.listModifierGroups(req.business!.id));
};

export const CreateModifierGroup = async (req: Request, res: Response) => {
  ok(res, await service.createModifierGroup(ctxFrom(req), req.body), 201);
};

export const UpdateModifierGroup = async (req: Request, res: Response) => {
  const groupId = parseIdOr404(req.params.groupId);
  ok(res, await service.updateModifierGroup(ctxFrom(req), groupId, req.body));
};

export const CreateModifierOption = async (req: Request, res: Response) => {
  const groupId = parseIdOr404(req.params.groupId);
  ok(
    res,
    await service.createModifierOption(ctxFrom(req), groupId, req.body),
    201,
  );
};

export const UpdateModifierOption = async (req: Request, res: Response) => {
  const groupId = parseIdOr404(req.params.groupId);
  const optionId = parseIdOr404(req.params.optionId);
  ok(
    res,
    await service.updateModifierOption(
      ctxFrom(req),
      groupId,
      optionId,
      req.body,
    ),
  );
};

// ---------------------------------------------------------------------------
// Outlet: harga & menu
// ---------------------------------------------------------------------------

export const ListOutletProducts = async (req: Request, res: Response) => {
  ok(res, await service.listOutletProducts(outletFrom(req)));
};

export const SetOutletProductPrice = async (req: Request, res: Response) => {
  const productId = parseIdOr404(req.params.productId);
  ok(
    res,
    await service.setOutletProductPrice(
      outletFrom(req),
      productId,
      req.body,
      auditMetaFromReq(req),
    ),
  );
};

export const SetOutletVariantPrice = async (req: Request, res: Response) => {
  const variantId = parseIdOr404(req.params.variantId);
  ok(
    res,
    await service.setOutletVariantPrice(
      outletFrom(req),
      variantId,
      req.body,
      auditMetaFromReq(req),
    ),
  );
};

export const GetOutletMenu = async (req: Request, res: Response) => {
  ok(res, await service.getOutletMenu(outletFrom(req), { includeStock: true }));
};

export const SetOutletProductSoldOut = async (req: Request, res: Response) => {
  const productId = parseIdOr404(req.params.productId);
  ok(
    res,
    await service.setOutletProductSoldOut(
      outletFrom(req),
      productId,
      req.body,
      auditMetaFromReq(req),
    ),
  );
};

export const SetOutletVariantSoldOut = async (req: Request, res: Response) => {
  const variantId = parseIdOr404(req.params.variantId);
  ok(
    res,
    await service.setOutletVariantSoldOut(
      outletFrom(req),
      variantId,
      req.body,
      auditMetaFromReq(req),
    ),
  );
};
