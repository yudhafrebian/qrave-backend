import { Router } from "express";
import { publicLimiter } from "../../middlewares/rateLimit";
import { requireAuth } from "../../middlewares/requireAuth";
import { loadOutletContext, requireOutletRole } from "../../middlewares/tenant";
import { validateBody } from "../../middlewares/validate";
import * as controller from "./order.controller";
import {
  addItemsSchema,
  cancelOrderSchema,
  discountSchema,
  createPosOrderSchema,
  createQrOrderSchema,
  updateOrderStatusSchema,
  voidItemsSchema,
} from "./order.schema";

// ---------------------------------------------------------------------------
// Staf outlet. Di-mount di /outlets → /outlets/:outletId/orders/...
// ---------------------------------------------------------------------------
export const outletOrderRouter = Router();

const o = [requireAuth, loadOutletContext];
const front = requireOutletRole("MANAGER", "CASHIER");

// Semua staf outlet boleh melihat order (dapur juga butuh).
outletOrderRouter.get("/:outletId/orders", ...o, controller.ListOrders);
outletOrderRouter.get("/:outletId/orders/:orderId", ...o, controller.GetOrder);

// Membuat & membatalkan order: kasir ke atas.
outletOrderRouter.post(
  "/:outletId/orders",
  ...o,
  front,
  validateBody(createPosOrderSchema),
  controller.CreatePosOrder,
);
outletOrderRouter.post(
  "/:outletId/orders/:orderId/cancel",
  ...o,
  front,
  validateBody(cancelOrderSchema),
  controller.CancelOrder,
);

// Hapus item dari order yang belum dibayar (mis. menu ternyata habis): kasir ke atas.
outletOrderRouter.post(
  "/:outletId/orders/:orderId/void-items",
  ...o,
  front,
  validateBody(voidItemsSchema),
  controller.VoidItems,
);

// Tambah item ke order yang belum dibayar (open bill): kasir ke atas.
outletOrderRouter.post(
  "/:outletId/orders/:orderId/items",
  ...o,
  front,
  validateBody(addItemsSchema),
  controller.AddItems,
);

// Diskon manual untuk order yang belum dibayar: MANAGER ke atas.
outletOrderRouter.put(
  "/:outletId/orders/:orderId/discount",
  ...o,
  requireOutletRole("MANAGER"),
  validateBody(discountSchema),
  controller.SetDiscount,
);
outletOrderRouter.delete(
  "/:outletId/orders/:orderId/discount",
  ...o,
  requireOutletRole("MANAGER"),
  controller.RemoveDiscount,
);

// Ubah status (masak → siap → disajikan → selesai): semua staf outlet.
outletOrderRouter.patch(
  "/:outletId/orders/:orderId/status",
  ...o,
  validateBody(updateOrderStatusSchema),
  controller.UpdateOrderStatus,
);

// ---------------------------------------------------------------------------
// Publik (pelanggan scan QR). Di-mount di /public → /public/tables/:qrToken/orders/...
// ---------------------------------------------------------------------------
export const publicOrderRouter = Router();

publicOrderRouter.post(
  "/tables/:qrToken/orders",
  publicLimiter,
  validateBody(createQrOrderSchema),
  controller.CreateQrOrder,
);
publicOrderRouter.get(
  "/tables/:qrToken/orders/:orderId",
  publicLimiter,
  controller.GetPublicOrder,
);
