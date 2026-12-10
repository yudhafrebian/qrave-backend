import { Router } from "express";
import { Role } from "../../generated/prisma/enums";
import { requireAuth } from "../../middlewares/requireAuth";
import { requireRole } from "../../middlewares/requireRole";
import { validateBody } from "../../middlewares/validate";
import * as controller from "./admin.controller";
import {
  activateSubscriptionSchema,
  updateUserStatusSchema,
} from "./admin.schema";
import * as panel from "../admin-panel/admin-panel.controller";
import {
  markRefundedSchema,
  suspendBusinessSchema,
  unsuspendBusinessSchema,
} from "../admin-panel/admin-panel.schema";
import { RunSettlement } from "../balance/balance.controller";
import * as bank from "../bank-account/bank-account.controller";
import { rejectSchema } from "../bank-account/bank-account.schema";
import * as wd from "../withdrawal/withdrawal.controller";
import {
  completeWithdrawalSchema,
  withdrawalReasonSchema,
} from "../withdrawal/withdrawal.schema";
import { RunSubscriptionJobs } from "../plan/plan.controller";

export const router = Router();

router.use(requireAuth, requireRole(Role.SUPER_ADMIN));

// Panel super admin: ringkasan, business, antrean refund, audit log.
router.get("/dashboard", panel.GetDashboard);
router.get("/businesses", panel.ListBusinesses);
router.get("/businesses/:id", panel.GetBusiness);
router.post(
  "/businesses/:id/suspend",
  validateBody(suspendBusinessSchema),
  panel.SuspendBusiness,
);
router.post(
  "/businesses/:id/unsuspend",
  validateBody(unsuspendBusinessSchema),
  panel.UnsuspendBusiness,
);
router.get("/payments/needs-refund", panel.ListNeedsRefund);
router.post(
  "/payments/:id/mark-refunded",
  validateBody(markRefundedSchema),
  panel.MarkRefunded,
);
router.get("/audit-logs", panel.ListAuditLogs);

router.get("/users", controller.ListUsers);
router.patch(
  "/users/:id/status",
  validateBody(updateUserStatusSchema),
  controller.UpdateUserStatus,
);
router.post(
  "/businesses/:id/subscription",
  validateBody(activateSubscriptionSchema),
  controller.ActivateSubscription,
);
router.get("/businesses/:id/invoices", controller.ListBusinessInvoices);
router.get("/invoices/:id", controller.InvoiceDetail);
router.post("/balances/settle", RunSettlement);
router.post("/subscriptions/run-jobs", RunSubscriptionJobs);

router.get("/bank-accounts", bank.AdminListBankAccounts);
router.post("/bank-accounts/:id/verify", bank.AdminVerifyBankAccount);
router.post(
  "/bank-accounts/:id/reject",
  validateBody(rejectSchema),
  bank.AdminRejectBankAccount,
);

router.get("/withdrawals", wd.AdminListWithdrawals);
router.post("/withdrawals/:id/process", wd.AdminProcessWithdrawal);
router.post(
  "/withdrawals/:id/complete",
  validateBody(completeWithdrawalSchema),
  wd.AdminCompleteWithdrawal,
);
router.post(
  "/withdrawals/:id/reject",
  validateBody(withdrawalReasonSchema),
  wd.AdminRejectWithdrawal,
);
router.post(
  "/withdrawals/:id/fail",
  validateBody(withdrawalReasonSchema),
  wd.AdminFailWithdrawal,
);
