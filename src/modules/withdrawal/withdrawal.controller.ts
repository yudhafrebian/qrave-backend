import type { Request, Response } from "express";
import { auditMetaFromReq } from "../../lib/audit";
import { parseIdOr404, parseOrThrow } from "../../lib/validation";
import { listWithdrawalsQuerySchema } from "./withdrawal.schema";
import * as service from "./withdrawal.service";

const outletFrom = (req: Request) => ({
  id: req.outlet!.id,
  businessId: req.outlet!.businessId,
});

export const RequestWithdrawal = async (req: Request, res: Response) => {
  const data = await service.requestWithdrawal(
    outletFrom(req),
    req.user!,
    req.body,
    auditMetaFromReq(req),
  );
  res.status(201).send({ success: true, data });
};

export const ListOutletWithdrawals = async (req: Request, res: Response) => {
  const query = parseOrThrow(listWithdrawalsQuerySchema, req.query);
  const result = await service.listOutletWithdrawals(req.outlet!.id, query);
  res
    .status(200)
    .send({ success: true, data: result.items, meta: result.meta });
};

// ---- super admin ----

export const AdminListWithdrawals = async (req: Request, res: Response) => {
  const query = parseOrThrow(listWithdrawalsQuerySchema, req.query);
  const result = await service.listWithdrawals(query);
  res
    .status(200)
    .send({ success: true, data: result.items, meta: result.meta });
};

const act =
  (build: (req: Request) => Parameters<typeof service.actOnWithdrawal>[1]) =>
  async (req: Request, res: Response) => {
    const data = await service.actOnWithdrawal(
      parseIdOr404(req.params.id),
      build(req),
      auditMetaFromReq(req),
    );
    res.status(200).send({ success: true, data });
  };

export const AdminProcessWithdrawal = act(() => ({ type: "process" }));
export const AdminCompleteWithdrawal = act((req) => ({
  type: "complete",
  transferReference: req.body.transferReference,
}));
export const AdminRejectWithdrawal = act((req) => ({
  type: "reject",
  reason: req.body.reason,
}));
export const AdminFailWithdrawal = act((req) => ({
  type: "fail",
  reason: req.body.reason,
}));
