import { Router } from "express";
import { requireAuth } from "../../middlewares/requireAuth";
import { loadOutletContext, requireBusinessRole, requireOutletRole } from "../../middlewares/tenant";
import { validateBody } from "../../middlewares/validate";
import * as controller from "./outlet.controller";
import {
  addOutletMemberSchema,
  chargeSettingSchema,
  updateOutletMemberSchema,
  updateOutletSchema,
} from "./outlet.schema";

export const router = Router();

router.use(requireAuth);

const ctx = loadOutletContext;
// OWNER/ADMIN business selalu lolos requireOutletRole.
const manager = requireOutletRole("MANAGER");
const businessAdmin = requireBusinessRole("OWNER", "ADMIN");

router.get("/:outletId", ctx, controller.Detail);
router.patch("/:outletId", ctx, businessAdmin, validateBody(updateOutletSchema), controller.Update);

router.get("/:outletId/members", ctx, manager, controller.ListMembers);
router.post("/:outletId/members", ctx, manager, validateBody(addOutletMemberSchema), controller.AddMember);
router.post("/:outletId/members/:memberId/resend-setup", ctx, manager, controller.ResendAccountSetup);
router.patch("/:outletId/members/:memberId", ctx, manager, validateBody(updateOutletMemberSchema), controller.UpdateMember);
router.delete("/:outletId/members/:memberId", ctx, manager, controller.RemoveMember);

// Semua staf outlet boleh melihat (kasir butuh untuk menghitung total).
router.get("/:outletId/charge-setting", ctx, controller.GetChargeSetting);
router.put("/:outletId/charge-setting", ctx, manager, validateBody(chargeSettingSchema), controller.ReplaceChargeSetting);
