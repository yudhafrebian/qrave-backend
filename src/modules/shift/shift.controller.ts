import type { Request, Response } from "express";
import { auditMetaFromReq } from "../../lib/audit";
import { parseIdOr404, parseOrThrow } from "../../lib/validation";
import { listShiftsQuerySchema } from "./shift.schema";
import * as service from "./shift.service";

// req.user! / req.outlet! aman: dijamin oleh requireAuth / loadOutletContext di route.

const outletFrom = (req: Request): service.OutletRef => ({
  id: req.outlet!.id,
  businessId: req.outlet!.businessId,
});

const actorFrom = (req: Request) => ({ userId: req.user!.id, meta: auditMetaFromReq(req) });

// MANAGER outlet dan OWNER/ADMIN business melihat angka sistem; KASIR menghitung buta.
const canSeeTotals = (req: Request) =>
  Boolean(req.business && req.business.id === req.outlet!.businessId) ||
  req.outlet!.role === "MANAGER";

const ok = (res: Response, data: unknown, status = 200) =>
  res.status(status).send({ success: true, data });

export const GetCurrent = async (req: Request, res: Response) => {
  ok(res, await service.getCurrentShift(req.outlet!.id, canSeeTotals(req)));
};

export const Open = async (req: Request, res: Response) => {
  ok(res, await service.openShift(outletFrom(req), req.body, actorFrom(req), canSeeTotals(req)), 201);
};

export const Close = async (req: Request, res: Response) => {
  ok(res, await service.closeShift(outletFrom(req), req.body, actorFrom(req)));
};

export const AddMovement = async (req: Request, res: Response) => {
  ok(res, await service.addCashMovement(outletFrom(req), req.body, actorFrom(req)), 201);
};

export const List = async (req: Request, res: Response) => {
  const query = parseOrThrow(listShiftsQuerySchema, req.query);
  const result = await service.listShifts(req.outlet!.id, query);
  res.status(200).send({ success: true, data: result.items, meta: result.meta });
};

export const Detail = async (req: Request, res: Response) => {
  const shiftId = parseIdOr404(req.params.shiftId);
  ok(res, await service.getShift(req.outlet!.id, shiftId));
};
