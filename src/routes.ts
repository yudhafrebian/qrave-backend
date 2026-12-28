import { Router } from "express";
import { requireCsrfHeader } from "./middlewares/csrf";
import { router as authRouter } from "./modules/auth/auth.routes";
import { router as adminRouter } from "./modules/admin/admin.routes";
import { router as planRouter } from "./modules/plan/plan.routes";
import { router as businessRouter } from "./modules/business/business.routes";
import { router as outletRouter } from "./modules/outlet/outlet.routes";
import {
  businessCatalogRouter,
  outletCatalogRouter,
} from "./modules/catalog/catalog.routes";
import {
  outletTableRouter,
  publicTableRouter,
} from "./modules/table/table.routes";
import {
  outletOrderRouter,
  publicOrderRouter,
} from "./modules/order/order.routes";
import {
  outletPaymentRouter,
  publicPaymentRouter,
} from "./modules/payment/payment.routes";
import { outletKitchenRouter } from "./modules/kitchen/kitchen.routes";
import { businessBillingRouter } from "./modules/billing/billing.routes";
import { webhookRouter } from "./modules/webhook/webhook.routes";
import { outletBalanceRouter } from "./modules/balance/balance.routes";
import {
  businessReportRouter,
  outletReportRouter,
} from "./modules/report/report.routes";
import { outletBankAccountRouter } from "./modules/bank-account/bank-account.routes";
import { outletWithdrawalRouter } from "./modules/withdrawal/withdrawal.routes";
import { outletReceiptRouter } from "./modules/receipt/receipt.routes";
import { outletShiftRouter } from "./modules/shift/shift.routes";
import { outletStockRouter } from "./modules/stock/stock.routes";
import { pitiSubMerchantRouter } from "./modules/piti-sub-merchant/piti-sub-merchant.routes";

export const api = Router();

api.use("/webhooks", webhookRouter);

api.use(requireCsrfHeader);
api.use("/auth", authRouter);
api.use("/admin", adminRouter);
api.use("/plans", planRouter);
api.use("/businesses", businessRouter);
api.use("/businesses", pitiSubMerchantRouter);
api.use("/businesses", businessCatalogRouter);
api.use("/businesses", businessBillingRouter);
api.use("/businesses", businessReportRouter);
api.use("/outlets", outletRouter);
api.use("/outlets", outletCatalogRouter);
api.use("/outlets", outletStockRouter);
api.use("/outlets", outletTableRouter);
api.use("/outlets", outletOrderRouter);
api.use("/outlets", outletPaymentRouter);
api.use("/outlets", outletKitchenRouter);
api.use("/outlets", outletBalanceRouter);
api.use("/outlets", outletReportRouter);
api.use("/outlets", outletBankAccountRouter);
api.use("/outlets", outletWithdrawalRouter);
api.use("/outlets", outletReceiptRouter);
api.use("/outlets", outletShiftRouter);
api.use("/public", publicTableRouter);
api.use("/public", publicOrderRouter);
api.use("/public", publicPaymentRouter);
