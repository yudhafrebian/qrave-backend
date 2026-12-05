import { Router } from "express";
import { requireAuth } from "../../middlewares/requireAuth";
import {
  loadOutletContext,
  requireBusinessRole,
  requireOutletRole,
} from "../../middlewares/tenant";
import { validateBody } from "../../middlewares/validate";
import * as controller from "./withdrawal.controller";
import { requestWithdrawalSchema } from "./withdrawal.schema";

// Di-mount di /outlets.
export const outletWithdrawalRouter = Router();
const o = [requireAuth, loadOutletContext];

// Riwayat penarikan: owner/admin business + manager outlet.
outletWithdrawalRouter.get(
  "/:outletId/withdrawals",
  ...o,
  requireOutletRole("MANAGER"),
  controller.ListOutletWithdrawals,
);

// Ajukan penarikan: hanya OWNER + kode OTP (purpose WITHDRAWAL).
outletWithdrawalRouter.post(
  "/:outletId/withdrawals",
  ...o,
  requireBusinessRole("OWNER"),
  validateBody(requestWithdrawalSchema),
  controller.RequestWithdrawal,
);
