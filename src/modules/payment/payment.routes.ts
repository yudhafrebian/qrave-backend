import { Router } from "express";
import { requireAuth } from "../../middlewares/requireAuth";
import { loadOutletContext, requireOutletRole } from "../../middlewares/tenant";
import { validateBody } from "../../middlewares/validate";
import * as controller from "./payment.controller";
import {
  cashRefundSchema,
  recordPaymentSchema,
  refundPaymentSchema,
} from "./payment.schema";
import { publicLimiter } from "../../middlewares/rateLimit";

// Di-mount di /outlets → /outlets/:outletId/...
export const outletPaymentRouter = Router();
export const publicPaymentRouter = Router();

const o = [requireAuth, loadOutletContext];

// Kasir ke atas mencatat pembayaran.
outletPaymentRouter.post(
  "/:outletId/orders/:orderId/payments",
  ...o,
  requireOutletRole("MANAGER", "CASHIER"),
  validateBody(recordPaymentSchema),
  controller.RecordPayment,
);

// Refund tunai di kasir untuk item yang dibatalkan setelah lunas: MANAGER ke atas.
outletPaymentRouter.post(
  "/:outletId/orders/:orderId/cash-refunds",
  ...o,
  requireOutletRole("MANAGER"),
  validateBody(cashRefundSchema),
  controller.CreateCashRefund,
);

// Refund: MANAGER ke atas.
outletPaymentRouter.post(
  "/:outletId/payments/:paymentId/refund",
  ...o,
  requireOutletRole("MANAGER"),
  validateBody(refundPaymentSchema),
  controller.RefundPayment,
);

// Mulai / lanjutkan pembayaran online (Midtrans Snap).
publicPaymentRouter.post(
  "/tables/:qrToken/orders/:orderId/pay",
  publicLimiter,
  controller.StartOnlinePayment,
);

// Status pembayaran (dipoll setelah popup Snap ditutup).
publicPaymentRouter.get(
  "/tables/:qrToken/orders/:orderId/payment",
  publicLimiter,
  controller.OnlinePaymentStatus,
);