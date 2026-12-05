import { Router } from "express";
import { requireAuth } from "../../middlewares/requireAuth";
import {
  loadBusinessContext,
  requireBusinessRole,
} from "../../middlewares/tenant";
import { validateBody } from "../../middlewares/validate";
import * as controller from "./billing.controller";
import { checkoutSchema } from "./billing.schema";

// Dipasang di /businesses.
export const businessBillingRouter = Router();

const ctx = [requireAuth, loadBusinessContext];

// Hanya OWNER yang membayar; OWNER/ADMIN boleh melihat status.
businessBillingRouter.post(
  "/:businessId/subscription/checkout",
  ...ctx,
  requireBusinessRole("OWNER"),
  validateBody(checkoutSchema),
  controller.Checkout,
);
businessBillingRouter.get(
  "/:businessId/subscription/payments/:paymentId",
  ...ctx,
  requireBusinessRole("OWNER", "ADMIN"),
  controller.PaymentDetail,
);
