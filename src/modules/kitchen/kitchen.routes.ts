import { Router } from "express";
import { requireAuth } from "../../middlewares/requireAuth";
import { requireFeature } from "../../middlewares/requireFeature";
import { loadOutletContext, requireOutletRole } from "../../middlewares/tenant";
import { validateBody } from "../../middlewares/validate";
import * as controller from "./kitchen.controller";
import { updateKitchenStatusSchema } from "./kitchen.schema";

// Layar dapur (KDS). Di-mount di /outlets → /outlets/:outletId/kitchen/...
// Fitur berbayar: paket FREE tidak punya `kds` → 403 plan_feature_unavailable.
export const outletKitchenRouter = Router();

const o = [requireAuth, loadOutletContext, requireFeature("kds")];
const kitchenStaff = requireOutletRole("MANAGER", "KITCHEN_STAFF");

// Semua staf outlet boleh melihat (kasir mengecek pesanan yang siap).
outletKitchenRouter.get(
  "/:outletId/kitchen/tickets",
  ...o,
  controller.ListTickets,
);

// Hanya dapur & manager yang mengubah status masakan.
outletKitchenRouter.patch(
  "/:outletId/kitchen/tickets/:ticketId",
  ...o,
  kitchenStaff,
  validateBody(updateKitchenStatusSchema),
  controller.UpdateTicketStatus,
);
outletKitchenRouter.patch(
  "/:outletId/kitchen/tickets/:ticketId/items/:itemId",
  ...o,
  kitchenStaff,
  validateBody(updateKitchenStatusSchema),
  controller.UpdateTicketItemStatus,
);

// Bahan habis: item tidak bisa dibuat.
outletKitchenRouter.post(
  "/:outletId/kitchen/tickets/:ticketId/items/:itemId/unavailable",
  ...o,
  kitchenStaff,
  controller.MarkTicketItemUnavailable,
);
