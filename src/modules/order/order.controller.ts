import type { Request, Response } from "express";
import { auditMetaFromReq } from "../../lib/audit";
import { notFoundError } from "../../lib/errors";
import { parseIdOr404, parseOrThrow } from "../../lib/validation";
import { qrTokenSchema } from "../table/table.schema";
import { listOrdersQuerySchema } from "./order.schema";
import * as service from "./order.service";

// req.user! / req.outlet! aman: dijamin oleh requireAuth / loadOutletContext di route.

const outletFrom = (req: Request): service.OutletCtx => ({
  id: req.outlet!.id,
  businessId: req.outlet!.businessId,
  timezone: req.outlet!.timezone,
});

const ok = (res: Response, data: unknown, status = 200) =>
  res.status(status).send({ success: true, data });

const readQrToken = (req: Request) => {
  const parsed = qrTokenSchema.safeParse(req.params.qrToken);
  if (!parsed.success) throw notFoundError();
  return parsed.data;
};

// ---------------------------------------------------------------------------
// Staf outlet
// ---------------------------------------------------------------------------

export const CreatePosOrder = async (req: Request, res: Response) => {
  ok(
    res,
    await service.createPosOrder(
      outletFrom(req),
      req.user!.id,
      req.body,
      auditMetaFromReq(req),
    ),
    201,
  );
};

export const ListOrders = async (req: Request, res: Response) => {
  const query = parseOrThrow(listOrdersQuerySchema, req.query);
  const result = await service.listOrders(req.outlet!.id, query);
  res
    .status(200)
    .send({ success: true, data: result.items, meta: result.meta });
};

export const GetOrder = async (req: Request, res: Response) => {
  const orderId = parseIdOr404(req.params.orderId);
  ok(res, await service.getOrder(req.outlet!.id, orderId));
};

export const UpdateOrderStatus = async (req: Request, res: Response) => {
  const orderId = parseIdOr404(req.params.orderId);
  ok(
    res,
    await service.updateOrderStatus(
      outletFrom(req),
      orderId,
      req.body.status,
      auditMetaFromReq(req),
    ),
  );
};

export const CancelOrder = async (req: Request, res: Response) => {
  const orderId = parseIdOr404(req.params.orderId);
  const canManage =
    req.business?.id === req.outlet!.businessId ||
    req.outlet!.role === "MANAGER";
  ok(
    res,
    await service.cancelOrder(outletFrom(req), orderId, req.body.reason, {
      meta: auditMetaFromReq(req),
      canManage,
    }),
  );
};

// ---------------------------------------------------------------------------
// Publik (pelanggan via QR)
// ---------------------------------------------------------------------------

export const CreateQrOrder = async (req: Request, res: Response) => {
  ok(
    res,
    await service.createQrOrder(
      readQrToken(req),
      req.body,
      auditMetaFromReq(req),
    ),
    201,
  );
};

export const GetPublicOrder = async (req: Request, res: Response) => {
  const orderId = parseIdOr404(req.params.orderId);
  ok(res, await service.getPublicOrder(readQrToken(req), orderId));
};
