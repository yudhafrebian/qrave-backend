import type { Request, Response, NextFunction } from "express";
import { prisma } from "../config/prisma";
import { HttpError } from "../lib/errors";
import type { Feature } from "../modules/plan/plan.constants";
import { getEntitlement } from "../modules/plan/plan.service";

// Pasang setelah loadBusinessContext / loadOutletContext.
export const requireFeature =
  (feature: Feature) =>
  async (req: Request, _res: Response, next: NextFunction) => {
    const businessId = req.business?.id ?? req.outlet?.businessId;
    if (!businessId)
      throw new Error("requireFeature: tenant context belum dimuat");

    const { features } = await getEntitlement(prisma, businessId);
    if (!features[feature]) {
      throw new HttpError(
        403,
        "plan_feature_unavailable",
        { feature: [feature] },
        "This feature is not available on your plan",
      );
    }
    next();
  };
