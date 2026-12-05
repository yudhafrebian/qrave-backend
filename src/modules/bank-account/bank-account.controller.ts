import type { Request, Response } from "express";
import { auditMetaFromReq } from "../../lib/audit";
import { parseIdOr404, parseOrThrow } from "../../lib/validation";
import { listBankAccountsQuerySchema } from "./bank-account.schema";
import * as service from "./bank-account.service";

const outletFrom = (req: Request) => ({
  id: req.outlet!.id,
  businessId: req.outlet!.businessId,
});

export const GetBankAccount = async (req: Request, res: Response) => {
  const data = await service.getBankAccount(req.outlet!.id);
  res.status(200).send({ success: true, data });
};

export const UpsertBankAccount = async (req: Request, res: Response) => {
  const data = await service.upsertBankAccount(
    outletFrom(req),
    req.user!,
    req.body,
    auditMetaFromReq(req),
  );
  res.status(200).send({ success: true, data });
};

// ---- super admin ----

export const AdminListBankAccounts = async (req: Request, res: Response) => {
  const query = parseOrThrow(listBankAccountsQuerySchema, req.query);
  const result = await service.listBankAccounts(query);
  res
    .status(200)
    .send({ success: true, data: result.items, meta: result.meta });
};

export const AdminVerifyBankAccount = async (req: Request, res: Response) => {
  const data = await service.reviewBankAccount(
    parseIdOr404(req.params.id),
    { verify: true },
    auditMetaFromReq(req),
  );
  res.status(200).send({ success: true, data });
};

export const AdminRejectBankAccount = async (req: Request, res: Response) => {
  const data = await service.reviewBankAccount(
    parseIdOr404(req.params.id),
    { verify: false, reason: req.body.reason },
    auditMetaFromReq(req),
  );
  res.status(200).send({ success: true, data });
};
