import type { PrismaClient } from "../../generated/prisma/client";
import { PLAN_DEFINITIONS } from "./plan.constants";

// Idempotent: aman dijalankan berulang (upsert by code / planId+interval).
export const seedPlans = async (db: PrismaClient) => {
  for (const def of PLAN_DEFINITIONS) {
    const data = {
      name: def.name,
      description: def.description,
      maxOutlets: def.maxOutlets,
      maxUsers: def.maxUsers,
      features: def.features,
      active: true,
    };
    const plan = await db.plan.upsert({
      where: { code: def.code },
      update: data,
      create: { code: def.code, ...data },
    });

    for (const price of def.prices) {
      const priceData = {
        amount: price.amount,
        discountAmount: price.discountAmount ?? 0,
        active: true,
      };
      await db.planPrice.upsert({
        where: {
          planId_interval: { planId: plan.id, interval: price.interval },
        },
        update: priceData,
        create: { planId: plan.id, interval: price.interval, ...priceData },
      });
    }
  }
};
