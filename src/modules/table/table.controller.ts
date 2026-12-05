import type { Request, Response } from "express";
import { auditMetaFromReq } from "../../lib/audit";
import { notFoundError } from "../../lib/errors";
import { parseIdOr404 } from "../../lib/validation";
import { qrTokenSchema } from "./table.schema";
import * as service from "./table.service";

// req.outlet! aman: dijamin oleh loadOutletContext di route.

const outletFrom = (req: Request): service.OutletRef => ({
  id: req.outlet!.id,
  businessId: req.outlet!.businessId,
});

const ok = (res: Response, data: unknown, status = 200) =>
  res.status(status).send({ success: true, data });

export const ListTables = async (req: Request, res: Response) => {
  ok(res, await service.listTables(req.outlet!.id));
};

export const CreateTable = async (req: Request, res: Response) => {
  ok(
    res,
    await service.createTable(outletFrom(req), req.body, auditMetaFromReq(req)),
    201,
  );
};

export const UpdateTable = async (req: Request, res: Response) => {
  const tableId = parseIdOr404(req.params.tableId);
  ok(
    res,
    await service.updateTable(
      outletFrom(req),
      tableId,
      req.body,
      auditMetaFromReq(req),
    ),
  );
};

export const RotateQr = async (req: Request, res: Response) => {
  const tableId = parseIdOr404(req.params.tableId);
  ok(
    res,
    await service.rotateQrToken(
      outletFrom(req),
      tableId,
      auditMetaFromReq(req),
    ),
  );
};

export const GetPublicTable = async (req: Request, res: Response) => {
  const parsed = qrTokenSchema.safeParse(req.params.qrToken);
  if (!parsed.success) throw notFoundError();
  ok(res, await service.getPublicTable(parsed.data));
};
