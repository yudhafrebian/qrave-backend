import { Router } from "express";
import { requireAuth } from "../../middlewares/requireAuth";
import { requireFeature } from "../../middlewares/requireFeature";
import {
  loadBusinessContext,
  loadOutletContext,
  requireBusinessRole,
  requireOutletRole,
} from "../../middlewares/tenant";
import * as controller from "./report.controller";

// Di-mount di /outlets. Laporan dasar: semua paket.
// Akses = owner/admin business + MANAGER outlet (kasir & dapur tidak).
export const outletReportRouter = Router();
const o = [requireAuth, loadOutletContext, requireOutletRole("MANAGER")];

outletReportRouter.get("/:outletId/reports/summary", ...o, controller.GetSummary);
outletReportRouter.get("/:outletId/reports/daily", ...o, controller.GetDailySales);
outletReportRouter.get(
  "/:outletId/reports/top-products",
  ...o,
  controller.GetTopProducts,
);

// Laporan lanjutan: hanya paket dengan fitur advancedReports (Pro).
const advanced = [...o, requireFeature("advancedReports")];

outletReportRouter.get("/:outletId/reports/hourly", ...advanced, controller.GetHourlySales);
outletReportRouter.get("/:outletId/reports/categories", ...advanced, controller.GetCategorySales);
outletReportRouter.get("/:outletId/reports/orders.csv", ...advanced, controller.ExportOrdersCsv);
outletReportRouter.get("/:outletId/reports/stock", ...advanced, controller.GetStockReport);
outletReportRouter.get("/:outletId/reports/stock.csv", ...advanced, controller.ExportStockCsv);

// Di-mount di /businesses. Perbandingan antar outlet: owner/admin business, Pro.
export const businessReportRouter = Router();

businessReportRouter.get(
  "/:businessId/reports/outlets",
  requireAuth,
  loadBusinessContext,
  requireBusinessRole("OWNER", "ADMIN"),
  requireFeature("advancedReports"),
  controller.GetOutletComparison,
);
