import { Router } from "express";
import { publicLimiter } from "../../middlewares/rateLimit";
import { requireAuth } from "../../middlewares/requireAuth";
import { loadOutletContext, requireOutletRole } from "../../middlewares/tenant";
import { validateBody } from "../../middlewares/validate";
import * as controller from "./table.controller";
import { createTableSchema, updateTableSchema } from "./table.schema";

// ---------------------------------------------------------------------------
// Kelola meja. Di-mount di /outlets → /outlets/:outletId/tables/...
// ---------------------------------------------------------------------------
export const outletTableRouter = Router();

const o = [requireAuth, loadOutletContext];
const manager = requireOutletRole("MANAGER");

// Semua staf outlet boleh melihat (kasir memilih meja saat order dine-in).
outletTableRouter.get("/:outletId/tables", ...o, controller.ListTables);
outletTableRouter.post(
  "/:outletId/tables",
  ...o,
  manager,
  validateBody(createTableSchema),
  controller.CreateTable,
);
outletTableRouter.patch(
  "/:outletId/tables/:tableId",
  ...o,
  manager,
  validateBody(updateTableSchema),
  controller.UpdateTable,
);
outletTableRouter.post(
  "/:outletId/tables/:tableId/rotate-qr",
  ...o,
  manager,
  controller.RotateQr,
);

// ---------------------------------------------------------------------------
// Publik (tanpa login). Di-mount di /public → /public/tables/:qrToken
// ---------------------------------------------------------------------------
export const publicTableRouter = Router();

publicTableRouter.get(
  "/tables/:qrToken",
  publicLimiter,
  controller.GetPublicTable,
);
