import { Router } from "express";
import { requireAuth } from "../../middlewares/requireAuth";
import { loadOutletContext, requireOutletRole } from "../../middlewares/tenant";
import { validateBody } from "../../middlewares/validate";
import * as controller from "./shift.controller";
import { cashMovementSchema, closeShiftSchema, openShiftSchema } from "./shift.schema";

// Di-mount di /outlets → /outlets/:outletId/shifts/...
export const outletShiftRouter = Router();

const o = [requireAuth, loadOutletContext];
const front = requireOutletRole("MANAGER", "CASHIER");
const manager = requireOutletRole("MANAGER");

// Kasir ke atas: shift yang sedang buka, buka, tutup, kas masuk/keluar.
outletShiftRouter.get("/:outletId/shifts/current", ...o, front, controller.GetCurrent);
outletShiftRouter.post("/:outletId/shifts", ...o, front, validateBody(openShiftSchema), controller.Open);
outletShiftRouter.post(
  "/:outletId/shifts/current/close",
  ...o,
  front,
  validateBody(closeShiftSchema),
  controller.Close,
);
outletShiftRouter.post(
  "/:outletId/shifts/current/movements",
  ...o,
  front,
  validateBody(cashMovementSchema),
  controller.AddMovement,
);

// Riwayat & detail shift (dengan selisih kas): MANAGER ke atas.
outletShiftRouter.get("/:outletId/shifts", ...o, manager, controller.List);
outletShiftRouter.get("/:outletId/shifts/:shiftId", ...o, manager, controller.Detail);
