import type { Request, Response } from "express";
import { parseOrThrow } from "../../lib/validation";
import { listBalanceTransactionsQuerySchema } from "./balance.schema";
import * as service from "./balance.service";

export const GetBalance = async (req: Request, res: Response) => {
  const data = await service.getBalance(req.outlet!.id);
  res.status(200).send({ success: true, data });
};

export const ListTransactions = async (req: Request, res: Response) => {
  const query = parseOrThrow(listBalanceTransactionsQuerySchema, req.query);
  const result = await service.listTransactions(req.outlet!.id, query);
  res
    .status(200)
    .send({ success: true, data: result.items, meta: result.meta });
};

// Super admin: jalankan settlement sekarang (tanpa menunggu scheduler).
export const RunSettlement = async (_req: Request, res: Response) => {
  const data = await service.settleDueBalances();
  res.status(200).send({ success: true, data });
};
