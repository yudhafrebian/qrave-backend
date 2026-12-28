import type { Request, Response } from "express";
import { auditMetaFromReq } from "../../lib/audit";
import { idempotencyFrom, markReplayed } from "../../lib/idempotency";
import { parseOrThrow } from "../../lib/validation";
import { listMovementsQuerySchema, listStockQuerySchema } from "./stock.schema";
import * as service from "./stock.service";

// req.outlet! aman: dijamin loadOutletContext di route.
const outletFrom = (req: Request): service.StockOutlet => ({
  id: req.outlet!.id,
  businessId: req.outlet!.businessId,
  timezone: req.outlet!.timezone,
});

export const ListStock = async (req: Request, res: Response) => {
  const query = parseOrThrow(listStockQuerySchema, req.query);
  res.status(200).send({ success: true, data: await service.listStock(outletFrom(req), query) });
};

export const SetStockTracking = async (req: Request, res: Response) => {
  const data = await service.setStockTracking(outletFrom(req), req.body, auditMetaFromReq(req));
  res.status(200).send({ success: true, data });
};

export const SetStockThreshold = async (req: Request, res: Response) => {
  const data = await service.setStockThreshold(outletFrom(req), req.body, auditMetaFromReq(req));
  res.status(200).send({ success: true, data });
};

export const ListStockMovements = async (req: Request, res: Response) => {
  const query = parseOrThrow(listMovementsQuerySchema, req.query);
  const { items, meta } = await service.listStockMovements(req.outlet!.id, query);
  res.status(200).send({ success: true, data: items, meta });
};

export const RecordStockMovement = async (req: Request, res: Response) => {
  const idem = idempotencyFrom(req, `stock.movement:${req.outlet!.id}`, req.body);
  const data = await service.recordStockMovement(
    outletFrom(req),
    req.body,
    auditMetaFromReq(req),
    idem,
  );
  markReplayed(res, idem);
  res.status(201).send({ success: true, data });
};
