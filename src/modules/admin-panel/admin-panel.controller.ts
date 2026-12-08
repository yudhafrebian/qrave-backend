import type { Request, Response } from "express";
import { auditMetaFromReq } from "../../lib/audit";
import { parseIdOr404, parseOrThrow } from "../../lib/validation";
import {
  listAuditLogsQuerySchema,
  listBusinessesQuerySchema,
  needsRefundQuerySchema,
} from "./admin-panel.schema";
import * as service from "./admin-panel.service";

export const GetDashboard = async (_req: Request, res: Response) => {
  const data = await service.getDashboard();
  res.status(200).send({ success: true, data });
};

export const ListBusinesses = async (req: Request, res: Response) => {
  const query = parseOrThrow(listBusinessesQuerySchema, req.query);
  const result = await service.listBusinesses(query);
  res.status(200).send({ success: true, data: result.items, meta: result.meta });
};

export const GetBusiness = async (req: Request, res: Response) => {
  const data = await service.getBusiness(parseIdOr404(req.params.id));
  res.status(200).send({ success: true, data });
};

export const SuspendBusiness = async (req: Request, res: Response) => {
  const data = await service.suspendBusiness(
    parseIdOr404(req.params.id),
    req.body.reason,
    auditMetaFromReq(req),
  );
  res.status(200).send({ success: true, data });
};

export const UnsuspendBusiness = async (req: Request, res: Response) => {
  const data = await service.unsuspendBusiness(
    parseIdOr404(req.params.id),
    req.body.reason,
    auditMetaFromReq(req),
  );
  res.status(200).send({ success: true, data });
};

export const ListNeedsRefund = async (req: Request, res: Response) => {
  const query = parseOrThrow(needsRefundQuerySchema, req.query);
  const result = await service.listNeedsRefund(query);
  res.status(200).send({ success: true, data: result.items, meta: result.meta });
};

export const MarkRefunded = async (req: Request, res: Response) => {
  const data = await service.markRefunded(
    parseIdOr404(req.params.id),
    req.body.reference,
    auditMetaFromReq(req),
  );
  res.status(200).send({ success: true, data });
};

export const ListAuditLogs = async (req: Request, res: Response) => {
  const query = parseOrThrow(listAuditLogsQuerySchema, req.query);
  const result = await service.listAuditLogs(query);
  res.status(200).send({ success: true, data: result.items, meta: result.meta });
};
