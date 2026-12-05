import type { Request, Response } from "express";
import * as service from "./plan.service";
import { runSubscriptionJobs } from "./subscription.job";

export const ListPlans = async (_req: Request, res: Response) => {
  const data = await service.listPlans();
  res.status(200).send({ success: true, data });
};

// Super admin: jalankan job siklus langganan sekarang (tanpa menunggu scheduler).
export const RunSubscriptionJobs = async (_req: Request, res: Response) => {
  const data = await runSubscriptionJobs();
  res.status(200).send({ success: true, data });
};
