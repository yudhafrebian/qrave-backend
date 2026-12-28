import { Router } from "express";
import { requireAuth } from "../../middlewares/requireAuth";
import { requireFeature } from "../../middlewares/requireFeature";
import { loadOutletContext, requireOutletRole } from "../../middlewares/tenant";
import { validateBody } from "../../middlewares/validate";
import * as controller from "./stock.controller";
import { stockMovementSchema, stockThresholdSchema, stockTrackingSchema } from "./stock.schema";

// Stok barang jadi per outlet, semua paket. Di-mount di /outlets.
export const outletStockRouter = Router();

const o = [requireAuth, loadOutletContext];
const manager = requireOutletRole("MANAGER");

// Semua staf melihat sisa stok; hanya MANAGER ke atas yang mengubahnya.
outletStockRouter.get(
  "/:outletId/stock",
  ...o,
  requireOutletRole("MANAGER", "CASHIER", "KITCHEN_STAFF"),
  controller.ListStock,
);
outletStockRouter.put(
  "/:outletId/stock/tracking",
  ...o,
  manager,
  validateBody(stockTrackingSchema),
  controller.SetStockTracking,
);
// Peringatan stok menipis: paket dengan fitur advancedReports (Pro).
outletStockRouter.put(
  "/:outletId/stock/threshold",
  ...o,
  manager,
  requireFeature("advancedReports"),
  validateBody(stockThresholdSchema),
  controller.SetStockThreshold,
);
outletStockRouter.get("/:outletId/stock/movements", ...o, manager, controller.ListStockMovements);
outletStockRouter.post(
  "/:outletId/stock/movements",
  ...o,
  manager,
  validateBody(stockMovementSchema),
  controller.RecordStockMovement,
);
