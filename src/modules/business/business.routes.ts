import { Router } from "express";
import { requireAuth } from "../../middlewares/requireAuth";
import { loadBusinessContext, requireBusinessRole } from "../../middlewares/tenant";
import { validateBody } from "../../middlewares/validate";
import * as controller from "./business.controller";
import {
  addBusinessMemberSchema,
  createBusinessSchema,
  createOutletSchema,
  outletStatusSchema,
  updateBusinessSchema,
} from "./business.schema";

export const router = Router();

router.use(requireAuth);

// Tanpa konteks business
router.post("/", validateBody(createBusinessSchema), controller.Create);
router.get("/", controller.ListMine);

// Dengan konteks business
const ctx = loadBusinessContext;
const admin = requireBusinessRole("OWNER", "ADMIN");
const owner = requireBusinessRole("OWNER");

router.get("/:businessId", ctx, controller.Detail);
router.patch("/:businessId", ctx, admin, validateBody(updateBusinessSchema), controller.Update);

router.get("/:businessId/members", ctx, admin, controller.ListMembers);
router.post("/:businessId/members", ctx, owner, validateBody(addBusinessMemberSchema), controller.AddMember);
router.delete("/:businessId/members/:memberId", ctx, owner, controller.RemoveMember);

router.get("/:businessId/outlets", ctx, admin, controller.ListOutlets);
router.post("/:businessId/outlets", ctx, admin, validateBody(createOutletSchema), controller.CreateOutlet);
router.patch("/:businessId/outlets/:outletId/status", ctx, admin, validateBody(outletStatusSchema), controller.SetOutletStatus);
