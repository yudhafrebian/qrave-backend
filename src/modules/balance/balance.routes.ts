import { Router } from "express";
import { requireAuth } from "../../middlewares/requireAuth";
import { loadOutletContext, requireOutletRole } from "../../middlewares/tenant";
import * as controller from "./balance.controller";

// Di-mount di /outlets. Saldo = owner/admin business + MANAGER outlet.
export const outletBalanceRouter = Router();
const o = [requireAuth, loadOutletContext, requireOutletRole("MANAGER")];

outletBalanceRouter.get("/:outletId/balance", ...o, controller.GetBalance);
outletBalanceRouter.get(
  "/:outletId/balance/transactions",
  ...o,
  controller.ListTransactions,
);
