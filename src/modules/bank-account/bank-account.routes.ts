import { Router } from "express";
import { requireAuth } from "../../middlewares/requireAuth";
import {
  loadOutletContext,
  requireBusinessRole,
  requireOutletRole,
} from "../../middlewares/tenant";
import { validateBody } from "../../middlewares/validate";
import * as controller from "./bank-account.controller";
import { upsertBankAccountSchema } from "./bank-account.schema";

// Di-mount di /outlets.
export const outletBankAccountRouter = Router();
const o = [requireAuth, loadOutletContext];

// Lihat (ter-mask): owner/admin business + manager outlet.
outletBankAccountRouter.get(
  "/:outletId/bank-account",
  ...o,
  requireOutletRole("MANAGER"),
  controller.GetBankAccount,
);

// Tambah / ganti: hanya OWNER + kode OTP (purpose BANK_ACCOUNT).
outletBankAccountRouter.put(
  "/:outletId/bank-account",
  ...o,
  requireBusinessRole("OWNER"),
  validateBody(upsertBankAccountSchema),
  controller.UpsertBankAccount,
);
